import { readdir, stat } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";

import { CliError } from "./errors";
import { isSupportedImage } from "./formats";

export interface ResolvedFile {
  filePath: string;
  relativePath: string;
}

async function walkDir(dir: string): Promise<string[]> {
  const results: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkDir(fullPath)));
    } else if (isSupportedImage(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

/**
 * Expands the command-line inputs into image files. A file named twice, or
 * reached through overlapping inputs (`dir dir/sub`), is listed once — the first
 * time it is reached — so it is never uploaded (and billed) twice.
 */
export async function resolveFiles(
  inputs: string[],
  warn: (message: string) => void,
): Promise<ResolvedFile[]> {
  const files = new Map<string, ResolvedFile>();
  const add = (filePath: string, relativePath: string) => {
    if (!files.has(filePath)) files.set(filePath, { filePath, relativePath });
  };

  for (const input of inputs) {
    const absPath = resolve(input);
    const info = await stat(absPath).catch(() => null);

    if (!info) {
      warn(`tinify: not found: ${input}`);
      continue;
    }

    if (info.isDirectory()) {
      for (const f of await walkDir(absPath)) add(f, relative(absPath, f));
    } else if (info.isFile()) {
      if (isSupportedImage(absPath)) {
        add(absPath, basename(absPath));
      } else {
        warn(`tinify: unsupported format: ${input}`);
      }
    }
  }

  if (files.size === 0) throw new CliError("no valid image files found");
  return [...files.values()];
}
