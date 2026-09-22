import tinify from "tinify";
import { stat, mkdir } from "fs/promises";
import { basename, dirname, extname, join } from "path";
import { convertMime, mimeForFile, type ConvertFormat } from "./formats";
import type { ResolvedFile } from "./files";
import type { UI } from "./ui";
import { preflightS3, s3Credentials, type S3Credentials, type S3Preflight } from "./s3";

export interface ResizeOptions {
  method: "fit" | "cover" | "scale" | "thumb";
  width?: number;
  height?: number;
}

export interface CompressOptions {
  convert?: ConvertFormat;
  output?: string;
  resize?: ResizeOptions;
  dryRun?: boolean;
  ui: UI;
}

/** Mirrors the Tinify API response shape, plus path metadata for CLI use. */
export interface CompressResult {
  input: { size: number; type: string };
  output: { size: number | null; type: string | null; width: number | null; height: number | null };
  path: string;
  outputPath: string;
  relativePath: string;
}

export interface FileFailure {
  path: string;
  message: string;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1_048_576) return (bytes / 1_048_576).toFixed(1) + " MB";
  if (bytes >= 1_024) return (bytes / 1_024).toFixed(0) + " KB";
  return bytes + " B";
}

async function compressFile(
  file: ResolvedFile,
  options: CompressOptions,
  claimed: Set<string>,
  s3Creds?: S3Credentials
): Promise<CompressResult> {
  const { filePath, relativePath } = file;
  const inputSize = (await stat(filePath)).size;
  const inputType = mimeForFile(filePath);

  if (options.dryRun) {
    options.ui.verbose(`[dry-run] ${relativePath} (${formatBytes(inputSize)})`);
    return {
      input: { size: inputSize, type: inputType },
      output: { size: null, type: null, width: null, height: null },
      path: filePath, outputPath: filePath, relativePath,
    };
  }

  const t0 = performance.now();
  options.ui.verbose(`Uploading ${relativePath} (${formatBytes(inputSize)})`);
  let source = tinify.fromFile(filePath);

  if (options.convert) {
    // tinify's bundled types predate JPEG XL; the API accepts image/jxl.
    source = source.convert({ type: convertMime(options.convert) as never });
    options.ui.verbose(`Converting ${relativePath} to ${options.convert}`);
  }

  if (options.resize) {
    source = source.resize(options.resize as any);
    options.ui.verbose(`Resizing ${relativePath}: ${options.resize.method} ${options.resize.width ?? ""}x${options.resize.height ?? ""}`);
  }

  let outputPath: string;

  if (s3Creds) {
    const s3Path = options.output!.slice(5); // remove "s3://"
    const fullS3Path = s3Path.endsWith("/")
      ? s3Path + relativePath
      : s3Path;

    options.ui.verbose(`Storing ${relativePath} to S3: ${fullS3Path}`);
    const meta = source.store({
      service: "s3",
      aws_access_key_id: s3Creds.accessKeyId,
      aws_secret_access_key: s3Creds.secretAccessKey,
      region: s3Creds.region,
      path: fullS3Path,
    });
    const [, width, height] = await Promise.all([
      meta.location(),
      meta.width(),
      meta.height(),
    ]);
    outputPath = `s3://${fullS3Path}`;
    options.ui.verbose(`Completed ${relativePath} in ${Math.round(performance.now() - t0)}ms`);

    return {
      input: { size: inputSize, type: inputType },
      output: { size: null, type: null, width: width ?? null, height: height ?? null },
      path: filePath, outputPath, relativePath,
    };
  }

  const result = source.result();

  if (options.convert) {
    const ext = await result.extension();
    const name = basename(filePath, extname(filePath));
    if (options.output) {
      const relDir = dirname(relativePath);
      const dir = relDir === "." ? options.output : join(options.output, relDir);
      await mkdir(dir, { recursive: true });
      outputPath = join(dir, `${name}.${ext}`);
    } else {
      outputPath = join(dirname(filePath), `${name}.${ext}`);
    }
  } else if (options.output) {
    const relDir = dirname(relativePath);
    const dir = relDir === "." ? options.output : join(options.output, relDir);
    await mkdir(dir, { recursive: true });
    outputPath = join(dir, basename(filePath));
  } else {
    outputPath = filePath;
  }

  // Two inputs can map to one output ("pic.avif" and "pic.jxl" both convert to
  // "pic.webp"). Files run concurrently, so the loser was silently overwritten
  // and which one survived was a race. Refuse rather than destroy an image.
  if (claimed.has(outputPath)) {
    throw new Error(
      `output collision: would overwrite ${outputPath}, already written by another input in this run`
    );
  }
  claimed.add(outputPath);

  await result.toFile(outputPath);

  const [outputSize, outputType, width, height] = await Promise.all([
    result.size(),
    result.mediaType(),
    result.width(),
    result.height(),
  ]);

  options.ui.verbose(`Completed ${relativePath} in ${Math.round(performance.now() - t0)}ms`);

  return {
    input: { size: inputSize, type: inputType },
    output: { size: outputSize ?? null, type: outputType ?? null, width: width ?? null, height: height ?? null },
    path: filePath, outputPath, relativePath,
  };
}

export async function compressFiles(
  files: ResolvedFile[],
  options: CompressOptions,
  preflight: S3Preflight = preflightS3
): Promise<{ results: CompressResult[]; failures: FileFailure[] }> {
  // tinify.fromFile() uploads (and bills) immediately, so everything that can be
  // checked without spending a credit is checked here, before the first file.
  const s3Creds = options.output?.startsWith("s3://") ? s3Credentials() : undefined;
  if (s3Creds && !options.dryRun) {
    await preflight(options.output!.slice(5).split("/")[0]!, s3Creds);
  }

  const concurrency = 2;
  const results: CompressResult[] = [];
  const failures: FileFailure[] = [];
  const claimed = new Set<string>();

  options.ui.start(files.length);

  for (let i = 0; i < files.length; ) {
    // S3 write permission can only be proven by a write, so the first upload goes
    // alone: a broken role costs one credit instead of one per file.
    const batch = files.slice(i, i + (s3Creds && i === 0 ? 1 : concurrency));
    i += batch.length;
    // A single bad file must not abort the batch: catch per-file, report, continue.
    const settled = await Promise.all(
      batch.map(async (file) => {
        try {
          const result = await compressFile(file, options, claimed, s3Creds);
          return { ok: true as const, file, result };
        } catch (err) {
          return { ok: false as const, file, error: err as Error };
        }
      })
    );
    for (const item of settled) {
      if (item.ok) {
        results.push(item.result);
        options.ui.onFileComplete(item.result);
      } else {
        options.ui.onFileError(item.file.relativePath, item.error);
        failures.push({ path: item.file.relativePath, message: item.error.message });
      }
    }
    if (s3Creds && results.length === 0 && failures.length > 0) {
      options.ui.error(
        "tinify: first S3 upload failed — aborting to avoid spending credits. " +
        "Fix the bucket permissions, or rerun with --output=<dir> to save locally."
      );
      break;
    }
  }

  options.ui.finish(results, options);
  return { results, failures };
}
