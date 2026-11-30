import { basename, dirname, join } from "node:path";

import * as clack from "@clack/prompts";

import { formatBytes } from "./bytes";
import type { CompressOptions, CompressResult, CompressSummary } from "./compress";

type SummaryOptions = Pick<CompressOptions, "dryRun" | "output" | "convert" | "resize">;
type LineOptions = Pick<CompressOptions, "dryRun" | "output">;

export interface UI {
  start(fileCount: number): void;
  onFileComplete(result: CompressResult): void;
  onFileError(filePath: string, error: Error): void;
  finish(summary: CompressSummary, options: SummaryOptions): void;
  error(message: string): void;
  /** Something the user should know about a file that was still processed. */
  warn(message: string): void;
  verbose(message: string): void;
}

export function isTTY(): boolean {
  return !!process.stdout.isTTY;
}

/**
 * A reader that stops early (`tinify dir | head`) closes the pipe, and the next write to it
 * fails with EPIPE (or EOF on Windows, where libuv reports a closed pipe that way). The rest
 * of the output has nowhere to go; that isn't an error, and the run's own exit code stands.
 * Other write errors are thrown as before.
 */
export function ignoreBrokenPipe(stream: NodeJS.EventEmitter): void {
  stream.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code !== "EPIPE" && err.code !== "EOF") throw err;
  });
}

function savings(inputSize: number, outputSize: number): number {
  if (!inputSize) return 0;
  return ((inputSize - outputSize) / inputSize) * 100;
}

/** The output's name, relative to the input's folder, when converting renamed it. */
function renamedTo(r: CompressResult): string | undefined {
  if (r.outputPath === null || basename(r.outputPath) === basename(r.path)) return undefined;
  const dir = dirname(r.relativePath);
  return dir === "." ? basename(r.outputPath) : join(dir, basename(r.outputPath));
}

export function formatResultLine(r: CompressResult, options: LineOptions): string {
  const name = r.relativePath;
  if (options.output.kind === "s3") {
    const line = `${name} → ${r.outputPath}`;
    return options.dryRun ? `${line}  ${formatBytes(r.input.size)}` : line;
  }
  if (options.dryRun) {
    const dest = r.outputPath === null ? " → (format chosen by Tinify)" : arrow(renamedTo(r));
    return `${name}${dest}  ${formatBytes(r.input.size)}`;
  }
  const sizes =
    r.output.size === null
      ? formatBytes(r.input.size)
      : `${formatBytes(r.input.size)} → ${formatBytes(r.output.size)}  (${Math.round(savings(r.input.size, r.output.size))}%)`;
  return `${name}${arrow(renamedTo(r))}  ${sizes}`;
}

function arrow(to: string | undefined): string {
  return to === undefined ? "" : ` → ${to}`;
}

export function summaryMessage(count: number, options: SummaryOptions, savedBytes: number): string {
  const img = count === 1 ? "image" : "images";
  if (options.dryRun) return `[DRY RUN] ${count} ${img} would be processed`;
  if (options.output.kind === "s3") return `${count} ${img} uploaded`;
  if (options.resize && options.convert) return `${count} ${img} resized and converted`;
  if (options.resize) return `${count} ${img} resized`;
  if (options.convert) return `${count} ${img} converted`;
  return `${count} ${img} compressed, saved ${formatBytes(savedBytes)} total`;
}

function createJsonUI(isVerbose: boolean): UI {
  const log: string[] = [];
  return {
    start() {},
    onFileComplete() {},
    onFileError() {},
    finish({ results, failures }, options) {
      // One shape always: scripts pipe to `.results[]` without caring whether a
      // file failed, --verbose was passed, or this was a dry run.
      const report = JSON.stringify({
        ...(options.dryRun ? { dryRun: true } : {}),
        results,
        ...(isVerbose && log.length > 0 ? { log } : {}),
        ...(failures.length > 0 ? { failures } : {}),
      });
      // Not console.log: in Bun (1.3.10), once process.stdout has been read (isTTY does),
      // console.log to a pipe loses everything past 64 KiB when the process exits.
      process.stdout.write(`${report}\n`);
    },
    error(message) {
      console.error(message);
    },
    warn(message) {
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
      bar?.advance(1, result.relativePath);
    },
    onFileError(filePath, err) {
      bar?.advance(1, filePath);
      clack.log.error(`tinify: ${filePath}: ${err.message}`);
    },
    finish({ results, failures }, options) {
      if (bar) {
        bar.stop();
        bar = null;
      }

      let saved = 0;
      for (const r of results) {
        if (r.output.size !== null) saved += r.input.size - r.output.size;
      }

      if (results.length > 0) {
        clack.log.info(results.map((r) => formatResultLine(r, options)).join("\n"));
      }

      const msg = summaryMessage(results.length, options, saved);
      if (options.dryRun) clack.log.step(msg);
      else clack.log.success(msg);
      if (failures.length > 0) {
        clack.log.warn(`${failures.length} file${failures.length === 1 ? "" : "s"} failed`);
      }
    },
    error(message) {
      clack.log.error(message);
    },
    warn(message) {
      clack.log.warn(message);
    },
    verbose(message) {
      if (isVerbose) console.error(message);
    },
  };
}

export function createUI(
  mode: "json" | "tui",
  options: { progress: boolean; verbose?: boolean },
): UI {
  if (mode === "json") return createJsonUI(!!options.verbose);
  return createTuiUI(options.progress, !!options.verbose);
}
