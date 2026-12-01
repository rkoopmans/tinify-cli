import { readdir, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { FileFailure } from "./compress";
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

/**
 * A path as the terminal shows it: from the current folder, or in full when getting
 * there would climb out of it (`../..`) or change drives.
 */
export function displayPath(path: string): string {
  const rel = relative(process.cwd(), path);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return resolve(path);
  return rel || ".";
}

export interface ResolvedFile {
  filePath: string;
  relativePath: string;
}

export interface FoundFiles {
  files: ResolvedFile[];
  /** Named paths that don't exist and folders that can't be read, in argument order, in full. */
  failures: FileFailure[];
}

interface WalkedFile {
  filePath: string;
  /** Where the file really is, which is what identifies it. */
  realPath: string;
}

interface Walk {
  /** Real path of the --output folder; a subfolder that is it isn't walked. */
  skipRealDir?: string;
  verbose?: (message: string) => void;
  warn: (message: string) => void;
  /** Appended to, never spread into a call, which breaks on huge folders. */
  files: WalkedFile[];
  failures: FileFailure[];
}

/** `stat` errors meaning the path leads nowhere: missing, under a file, or a symlink loop. */
const NOT_FOUND = new Set(["ENOENT", "ENOTDIR", "ELOOP"]);

/**
 * Walks `dir`. Messages name it `shown`, as the user would type it: the argument
 * joined with the path below it. `realDir` is its real path, derived from the input
 * folder's real path and the relative path, so no syscall is needed per folder. A
 * folder that can't be read is a failure under its full path, and the walk carries on
 * elsewhere.
 */
async function walkDir(dir: string, shown: string, realDir: string, walk: Walk): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(
    (err: NodeJS.ErrnoException) => {
      walk.failures.push({ path: dir, message: `can't read this folder (${err.code})` });
      return [];
    },
  );
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    const shownPath = join(shown, entry.name);
    if (entry.isDirectory()) {
      const realSub = join(realDir, entry.name);
      if (realSub === walk.skipRealDir) {
        walk.verbose?.(`skipping ${shownPath}: it's the --output folder`);
        continue;
      }
      await walkDir(fullPath, shownPath, realSub, walk);
    } else if (isSupportedImage(entry.name)) {
      // A symlinked image's real path is its target's; any other file's is derived.
      // A symlink to nothing is skipped.
      const realFile = entry.isSymbolicLink()
        ? await realPath(fullPath).catch(() => undefined)
        : join(realDir, entry.name);
      if (realFile === undefined) walk.warn(`tinify: not found: ${shownPath}`);
      else walk.files.push({ filePath: fullPath, realPath: realFile });
    }
  }
}

const depth = (relativePath: string) => relativePath.split(sep).length;

/**
 * Expands the command-line inputs into image files. A file named twice, or reached
 * through overlapping inputs (`dir dir/sub`), is listed once, by its real path, under
 * the path from the outermost folder that reaches it: it is never uploaded (and
 * billed) twice. A named path that doesn't exist, or a folder that can't be read, is
 * a failure; the rest is still found. With no file left, the failures are warned
 * about and nothing is compressed.
 */
export async function resolveFiles(
  inputs: string[],
  warn: (message: string) => void,
  options: { outputDir?: string; verbose?: (message: string) => void } = {},
): Promise<FoundFiles> {
  const skipRealDir = options.outputDir
    ? await realPath(options.outputDir).catch(() => undefined)
    : undefined;
  const found = new Map<string, ResolvedFile>();
  const failures: FileFailure[] = [];
  const add = (filePath: string, real: string, relativePath: string) => {
    const listed = found.get(real);
    if (!listed || depth(relativePath) > depth(listed.relativePath)) {
      found.set(real, { filePath, relativePath });
    }
  };

  for (const input of inputs) {
    const absPath = resolve(input);
    const info = await stat(absPath).catch((err: NodeJS.ErrnoException) => {
      const message = NOT_FOUND.has(err.code ?? "") ? "not found" : `can't read it (${err.code})`;
      failures.push({ path: absPath, message });
      return null;
    });
    if (!info) continue;

    if (info.isDirectory()) {
      // Bun's realpath on macOS fails on a folder it can't read (EACCES), where a walk
      // would fail on it too: either way, only this folder fails.
      const realInput = await realPath(absPath).catch((err: NodeJS.ErrnoException) => {
        failures.push({ path: absPath, message: `can't read this folder (${err.code})` });
        return undefined;
      });
      if (realInput === undefined) continue;
      if (skipRealDir !== undefined && realInput === skipRealDir) {
        warn(`tinify: skipping ${input}: it's the --output folder`);
        continue;
      }
      const walk: Walk = { skipRealDir, verbose: options.verbose, warn, files: [], failures };
      await walkDir(absPath, input, realInput, walk);
      for (const f of walk.files) add(f.filePath, f.realPath, relative(absPath, f.filePath));
    } else if (info.isFile()) {
      if (isSupportedImage(absPath)) {
        add(absPath, await realPath(absPath), basename(absPath));
      } else {
        warn(`tinify: unsupported format: ${input}`);
      }
    } else {
      warn(`tinify: not a file or folder: ${input}`);
    }
  }

  if (found.size === 0) {
    for (const f of failures) warn(`tinify: ${displayPath(f.path)}: ${f.message}`);
    throw new CliError("no valid image files found");
  }
  return { files: [...found.values()], failures };
}
