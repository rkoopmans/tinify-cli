import { stat, readdir } from "fs/promises";
import { join, extname, resolve } from "path";

const SUPPORTED_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".avif"]);

function isSupportedImage(filePath: string): boolean {
  return SUPPORTED_EXTENSIONS.has(extname(filePath).toLowerCase());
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

export async function resolveFiles(inputs: string[]): Promise<string[]> {
  const files: string[] = [];

  for (const input of inputs) {
    const absPath = resolve(input);
    const info = await stat(absPath).catch(() => null);

    if (!info) {
      console.error(`Not found: ${input}`);
      continue;
    }

    if (info.isDirectory()) {
      files.push(...(await walkDir(absPath)));
    } else if (info.isFile()) {
      if (isSupportedImage(absPath)) {
        files.push(absPath);
      } else {
        console.error(`Unsupported format: ${input}`);
      }
    }
  }

  if (files.length === 0) {
    console.error("No valid image files found.");
    process.exit(1);
  }

  return files;
}
