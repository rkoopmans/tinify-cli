import tinify from "tinify";
import { stat } from "fs/promises";
import { basename, dirname, extname, join } from "path";

type ConvertFormat = "best" | "webp" | "avif" | "jpeg";

export interface CompressOptions {
  convert?: ConvertFormat;
  output?: string;
  pretty?: boolean;
}

export interface CompressResult {
  input: string;
  output: string;
  originalSize: number;
  newSize: number | null;
  savings: number;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) return (bytes / 1_000_000).toFixed(1) + " MB";
  if (bytes >= 1_000) return (bytes / 1_000).toFixed(0) + " KB";
  return bytes + " B";
}

async function compressFile(
  filePath: string,
  options: CompressOptions
): Promise<CompressResult> {
  const originalSize = (await stat(filePath)).size;
  let source = tinify.fromFile(filePath);

  const isS3 = options.output?.startsWith("s3://");

  if (options.convert) {
    const type =
      options.convert === "best"
        ? "*/*"
        : (`image/${options.convert}` as const);
    source = source.convert({ type });
  }

  let outputPath: string;

  if (isS3) {
    const s3Path = options.output!.slice(5); // remove "s3://"
    const { AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_REGION } = process.env;
    if (!AWS_ACCESS_KEY_ID || !AWS_SECRET_ACCESS_KEY) {
      throw new Error(
        "S3 upload requires AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY environment variables"
      );
    }
    const fullS3Path = s3Path.endsWith("/")
      ? s3Path + basename(filePath)
      : s3Path;

    const meta = source.store({
      service: "s3",
      aws_access_key_id: AWS_ACCESS_KEY_ID,
      aws_secret_access_key: AWS_SECRET_ACCESS_KEY,
      region: AWS_REGION || "us-east-1",
      path: fullS3Path,
    });
    await meta.location();
    outputPath = `s3://${fullS3Path}`;

    return { input: filePath, output: outputPath, originalSize, newSize: null, savings: 0 };
  }

  if (options.convert) {
    const result = source.result();
    const ext = await result.extension();
    const name = basename(filePath, extname(filePath));
    const dir = options.output || dirname(filePath);
    outputPath = join(dir, `${name}.${ext}`);
  } else if (options.output) {
    outputPath = join(options.output, basename(filePath));
  } else {
    outputPath = filePath;
  }

  await source.toFile(outputPath);

  const newSize = (await stat(outputPath)).size;
  const savings = originalSize > 0 ? ((originalSize - newSize) / originalSize) * 100 : 0;

  return { input: filePath, output: outputPath, originalSize, newSize, savings };
}

function printPretty(results: CompressResult[], options: CompressOptions) {
  const isS3 = options.output?.startsWith("s3://");
  const isConvert = !!options.convert;
  let totalOriginal = 0;
  let totalNew = 0;

  for (const r of results) {
    totalOriginal += r.originalSize;
    if (r.newSize !== null) totalNew += r.newSize;

    const name = basename(r.input);
    if (isS3) {
      console.log(`  ${name} → ${r.output}`);
    } else if (isConvert && r.output !== r.input) {
      console.log(
        `  ${name} → ${basename(r.output)}  ${formatBytes(r.originalSize)} → ${formatBytes(r.newSize!)}  (${Math.round(r.savings)}%)`
      );
    } else {
      console.log(
        `  ${name}  ${formatBytes(r.originalSize)} → ${formatBytes(r.newSize!)}  (${Math.round(r.savings)}%)`
      );
    }
  }

  const count = results.length;
  const img = count === 1 ? "image" : "images";

  if (isS3) {
    console.log(`\n  ✓ ${count} ${img} uploaded`);
  } else if (isConvert) {
    console.log(`\n  ✓ ${count} ${img} converted`);
  } else {
    const saved = totalOriginal - totalNew;
    console.log(
      `\n  ✓ ${count} ${img} compressed, saved ${formatBytes(saved)} total`
    );
  }
}

export async function compressFiles(
  files: string[],
  options: CompressOptions
): Promise<void> {
  const concurrency = 5;
  const results: CompressResult[] = [];

  for (let i = 0; i < files.length; i += concurrency) {
    const batch = files.slice(i, i + concurrency);
    const batchResults = await Promise.all(
      batch.map((file) => compressFile(file, options))
    );
    results.push(...batchResults);
  }

  if (options.pretty) {
    printPretty(results, options);
  } else {
    console.log(JSON.stringify(results));
  }
}
