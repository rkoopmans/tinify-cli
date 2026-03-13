import * as clack from "@clack/prompts";
import { basename, dirname } from "path";
import { formatBytes, type CompressResult, type CompressOptions } from "./compress";

export interface UI {
  start(fileCount: number): void;
  onFileComplete(result: CompressResult): void;
  onFileError(filePath: string, error: Error): void;
  finish(results: CompressResult[], options: CompressOptions): void;
  error(message: string): void;
}

export function isTTY(): boolean {
  return !!process.stdout.isTTY;
}

function savings(r: CompressResult): number {
  if (!r.input.size || r.output.size === null) return 0;
  return ((r.input.size - r.output.size) / r.input.size) * 100;
}

function createJsonUI(): UI {
  return {
    start() {},
    onFileComplete() {},
    onFileError() {},
    finish(results) {
      console.log(JSON.stringify(results));
    },
    error(message) {
      console.error(message);
    },
  };
}

function createTuiUI(showProgress: boolean): UI {
  let bar: ReturnType<typeof clack.progress> | null = null;

  return {
    start(fileCount) {
      if (showProgress) {
        bar = clack.progress({ max: fileCount });
        bar.start("Compressing...");
      }
    },
    onFileComplete(result) {
      if (bar) {
        bar.advance(1, result.relativePath);
      }
    },
    onFileError(filePath, err) {
      clack.log.error(`tinify: ${filePath}: ${err.message}`);
    },
    finish(results, options) {
      if (bar) {
        bar.stop();
        bar = null;
      }

      const isS3 = options.output?.startsWith("s3://");
      const isConvert = !!options.convert;
      const isResize = !!options.resize;
      let totalInput = 0;
      let totalOutput = 0;

      const lines: string[] = [];
      for (const r of results) {
        totalInput += r.input.size;
        if (r.output.size !== null) totalOutput += r.output.size;

        const name = r.relativePath;
        if (isS3) {
          lines.push(`${name} → ${r.outputPath}`);
        } else if (isConvert && r.outputPath !== r.path) {
          const outName = dirname(r.relativePath) === "."
            ? basename(r.outputPath)
            : dirname(r.relativePath) + "/" + basename(r.outputPath);
          lines.push(
            `${name} → ${outName}  ${formatBytes(r.input.size)} → ${formatBytes(r.output.size!)}  (${Math.round(savings(r))}%)`
          );
        } else {
          lines.push(
            `${name}  ${formatBytes(r.input.size)} → ${formatBytes(r.output.size!)}  (${Math.round(savings(r))}%)`
          );
        }
      }

      clack.log.info(lines.join("\n"));

      const count = results.length;
      const img = count === 1 ? "image" : "images";

      if (isS3) {
        clack.log.success(`${count} ${img} uploaded`);
      } else if (isResize && isConvert) {
        clack.log.success(`${count} ${img} resized and converted`);
      } else if (isResize) {
        clack.log.success(`${count} ${img} resized`);
      } else if (isConvert) {
        clack.log.success(`${count} ${img} converted`);
      } else {
        const saved = totalInput - totalOutput;
        clack.log.success(`${count} ${img} compressed, saved ${formatBytes(saved)} total`);
      }
    },
    error(message) {
      clack.log.error(message);
    },
  };
}

export function createUI(mode: "json" | "tui", options: { progress: boolean }): UI {
  if (mode === "json") return createJsonUI();
  return createTuiUI(options.progress);
}
