import { stat, readdir } from "fs/promises";
import { join, extname, resolve, relative, basename } from "path";
import type { UI } from "./ui";

const SUPPORTED_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".avif"]);

function isSupportedImage(filePath: string): boolean {
  return SUPPORTED_EXTENSIONS.has(extname(filePath).toLowerCase());
}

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

export async function resolveFiles(inputs: string[], ui?: UI): Promise<ResolvedFile[]> {
  const files: ResolvedFile[] = [];
  const warn = (msg: string) => ui ? ui.error(msg) : console.error(msg);

  for (const input of inputs) {
    const absPath = resolve(input);
    const info = await stat(absPath).catch(() => null);

    if (!info) {
      warn(`tinify: not found: ${input}`);
      continue;
    }

    if (info.isDirectory()) {
      const found = await walkDir(absPath);
      for (const f of found) {
        files.push({ filePath: f, relativePath: relative(absPath, f) });
      }
    } else if (info.isFile()) {
      if (isSupportedImage(absPath)) {
        files.push({ filePath: absPath, relativePath: basename(absPath) });
      } else {
        warn(`tinify: unsupported format: ${input}`);
      }
    }
  }

  if (files.length === 0) {
    console.error("tinify: no valid image files found");
    process.exit(1);
  }

  return files;
}
