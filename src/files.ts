import { readdir, realpath, stat } from "node:fs/promises";
import { basename, join, relative, resolve, sep } from "node:path";

import { CliError } from "./errors";
import { isSupportedImage } from "./formats";

/**
 * `realpath`, except where it fails with EISDIR (some Windows virtual drives): there
 * the resolved path stands in. Any other error is thrown as it is.
 */
export async function realPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EISDIR") return resolve(path);
    throw err;
  }
}

export interface ResolvedFile {
  filePath: string;
  relativePath: string;
}

interface WalkOptions {
  /** Real path of the --output folder; a subfolder that is it isn't walked. */
  skipRealDir?: string;
  verbose?: (message: string) => void;
}

interface WalkedFile {
  filePath: string;
  /** Where the file really is, which is what identifies it. */
  realPath: string;
}

/**
 * `realDir` is the real path of `dir`, derived from the input folder's real path
 * and the relative path, so no syscall is needed per folder. Files are appended to
 * `results` (never spread into a call, which breaks on huge folders).
 */
async function walkDir(
  dir: string,
  realDir: string,
  options: WalkOptions,
  results: WalkedFile[],
): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      const realSub = join(realDir, entry.name);
      if (realSub === options.skipRealDir) {
        options.verbose?.(`skipping ${fullPath}: it's the --output folder`);
        continue;
      }
      await walkDir(fullPath, realSub, options, results);
    } else if (isSupportedImage(entry.name)) {
      // A symlinked image's real path is its target's; any other file's is derived.
      const realFile = entry.isSymbolicLink()
        ? await realPath(fullPath).catch(() => join(realDir, entry.name))
        : join(realDir, entry.name);
      results.push({ filePath: fullPath, realPath: realFile });
    }
  }
}

const depth = (relativePath: string) => relativePath.split(sep).length;

/**
 * Expands the command-line inputs into image files. A file named twice, or
 * reached through overlapping inputs (`dir dir/sub`), is listed once, by its real
 * path, under the path from the outermost folder that reaches it — so it is never uploaded (and billed) twice.
 */
export async function resolveFiles(
  inputs: string[],
  warn: (message: string) => void,
  options: { outputDir?: string; verbose?: (message: string) => void } = {},
): Promise<ResolvedFile[]> {
  const skipRealDir = options.outputDir
    ? await realPath(options.outputDir).catch(() => undefined)
    : undefined;
  const files = new Map<string, ResolvedFile>();
  const add = (filePath: string, real: string, relativePath: string) => {
    const listed = files.get(real);
    if (!listed || depth(relativePath) > depth(listed.relativePath)) {
      files.set(real, { filePath, relativePath });
    }
  };

  for (const input of inputs) {
    const absPath = resolve(input);
    const info = await stat(absPath).catch(() => null);

    if (!info) {
      warn(`tinify: not found: ${input}`);
      continue;
    }

    if (info.isDirectory()) {
      const realInput = await realPath(absPath);
      if (skipRealDir !== undefined && realInput === skipRealDir) {
        warn(`tinify: skipping ${input}: it's the --output folder`);
        continue;
      }
      const walked: WalkedFile[] = [];
      await walkDir(absPath, realInput, { skipRealDir, verbose: options.verbose }, walked);
      for (const f of walked) add(f.filePath, f.realPath, relative(absPath, f.filePath));
    } else if (info.isFile()) {
      if (isSupportedImage(absPath)) {
        add(absPath, await realPath(absPath), basename(absPath));
      } else {
        warn(`tinify: unsupported format: ${input}`);
      }
    }
  }

  if (files.size === 0) throw new CliError("no valid image files found");
  return [...files.values()];
}
