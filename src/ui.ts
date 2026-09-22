import * as clack from "@clack/prompts";
import { basename, dirname } from "path";
import { formatBytes, type CompressResult, type CompressOptions } from "./compress";

export interface UI {
  start(fileCount: number): void;
  onFileComplete(result: CompressResult): void;
  onFileError(filePath: string, error: Error): void;
  finish(results: CompressResult[], options: CompressOptions): void;
  error(message: string): void;
  verbose(message: string): void;
}

export function isTTY(): boolean {
  return !!process.stdout.isTTY;
}

function savings(r: CompressResult): number {
  if (!r.input.size || r.output.size === null) return 0;
  return ((r.input.size - r.output.size) / r.input.size) * 100;
}

type LineOptions = Pick<CompressOptions, "dryRun" | "output" | "convert">;
type SummaryOptions = Pick<CompressOptions, "dryRun" | "output" | "convert" | "resize">;

export function formatResultLine(r: CompressResult, options: LineOptions): string {
  const name = r.relativePath;
  if (options.dryRun) {
    return `${name}  ${formatBytes(r.input.size)}`;
  }
  if (options.output?.startsWith("s3://")) {
    return `${name} → ${r.outputPath}`;
  }
  if (options.convert && r.outputPath !== r.path) {
    const outName = dirname(r.relativePath) === "."
      ? basename(r.outputPath)
      : dirname(r.relativePath) + "/" + basename(r.outputPath);
    return `${name} → ${outName}  ${formatBytes(r.input.size)} → ${formatBytes(r.output.size!)}  (${Math.round(savings(r))}%)`;
  }
  return `${name}  ${formatBytes(r.input.size)} → ${formatBytes(r.output.size!)}  (${Math.round(savings(r))}%)`;
}

export function summaryMessage(count: number, options: SummaryOptions, savedBytes: number): string {
  const img = count === 1 ? "image" : "images";
  if (options.dryRun) return `[DRY RUN] ${count} ${img} would be processed`;
  if (options.output?.startsWith("s3://")) return `${count} ${img} uploaded`;
  if (options.resize && options.convert) return `${count} ${img} resized and converted`;
  if (options.resize) return `${count} ${img} resized`;
  if (options.convert) return `${count} ${img} converted`;
  return `${count} ${img} compressed, saved ${formatBytes(savedBytes)} total`;
}

function createJsonUI(isVerbose: boolean): UI {
  const log: string[] = [];
  const failures: { path: string; message: string }[] = [];
  return {
    start() {},
    onFileComplete() {},
    onFileError(filePath, error) {
      failures.push({ path: filePath, message: error.message });
    },
    finish(results, options) {
      // One shape always: scripts pipe to `.results[]` without caring whether a
      // file failed, --verbose was passed, or this was a dry run.
      console.log(JSON.stringify({
        ...(options.dryRun ? { dryRun: true } : {}),
        results,
        ...(isVerbose && log.length > 0 ? { log } : {}),
        ...(failures.length > 0 ? { failures } : {}),
      }));
    },
    error(message) {
      console.error(message);
    },
    verbose(message) {
      if (isVerbose) log.push(message);
    },
  };
}

function createTuiUI(showProgress: boolean, isVerbose: boolean): UI {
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

      let totalInput = 0;
      let totalOutput = 0;
      for (const r of results) {
        totalInput += r.input.size;
        if (r.output.size !== null) totalOutput += r.output.size;
      }

      if (results.length > 0) {
        clack.log.info(results.map((r) => formatResultLine(r, options)).join("\n"));
      }

      const msg = summaryMessage(results.length, options, totalInput - totalOutput);
      if (options.dryRun) clack.log.step(msg);
      else clack.log.success(msg);
    },
    error(message) {
      clack.log.error(message);
    },
    verbose(message) {
      if (isVerbose) console.error(message);
    },
  };
}

export function createUI(mode: "json" | "tui", options: { progress: boolean; verbose?: boolean }): UI {
  if (mode === "json") return createJsonUI(!!options.verbose);
  return createTuiUI(options.progress, !!options.verbose);
}
