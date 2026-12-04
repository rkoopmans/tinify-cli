import type { compressFiles, SafeWrites } from "@tinify/core/compress";
import type { PrepareDeps } from "@tinify/core/run";
import { prepareRun } from "@tinify/core/run";

import type { CompressParams } from "./args";
import { fromCoreError, ToolError } from "./errors";
import type { Job, JobRunner } from "./jobs";
import { jobUI } from "./ui";

export interface RunJobDeps extends PrepareDeps {
  compressFiles: typeof compressFiles;
  lock: SafeWrites["lock"];
  imageTimeoutMs: number;
  /** tinify.compressionCount after the job; undefined when unknown. */
  compressionCount: () => number | undefined;
}

const PREFIX = "tinify: ";
const withoutPrefix = (message: string) =>
  message.startsWith(PREFIX) ? message.slice(PREFIX.length) : message;

/** Runs a compress job: prepares with core, compresses, and feeds the job. */
export function compressJobRunner(deps: RunJobDeps): JobRunner<CompressParams> {
  return async (job: Job, params: CompressParams) => {
    const warn = (message: string) => job.warn(withoutPrefix(message));
    job.costPerImage = 1 + (params.resize ? 1 : 0) + (params.convert ? 1 : 0);
    try {
      const prepared = await prepareRun(
        {
          inputs: params.paths,
          output:
            params.output_dir === undefined
              ? { kind: "in-place" }
              : { kind: "dir", dir: params.output_dir },
          dryRun: params.dry_run,
          find: {
            outputDir: params.output_dir,
            hidden: params.include_hidden,
            confineSymlinks: true,
            flags: { output: "output_dir", hidden: "include_hidden" },
          },
          warn,
          recordWarn: warn,
        },
        deps,
      );
      for (const path of prepared.outside) {
        job.add({
          kind: "skipped",
          skipped: { path, outputPath: path, reason: "outside-named-paths" },
        });
      }
      await deps.compressFiles(prepared.files, {
        output:
          params.output_dir === undefined
            ? { kind: "in-place" }
            : { kind: "dir", dir: params.output_dir },
        convert: params.convert,
        resize: params.resize,
        dryRun: params.dry_run,
        recompress: params.recompress,
        record: prepared.record,
        inputFailures: prepared.failures,
        ui: jobUI(job, prepared.outside.length),
        signal: job.shutdownSignal,
        gracefulStop: job.stopSignal,
        neverWriteInput: params.tool === "tinify_compress",
        imageTimeoutMs: deps.imageTimeoutMs,
        safeWrites: { lock: deps.lock },
      });
      // A dry run makes no request, so the client's count would be an earlier job's.
      if (!params.dry_run) job.compressionsThisMonth = deps.compressionCount() ?? null;
    } catch (err) {
      if (err instanceof ToolError) throw err;
      const mapped = fromCoreError(err);
      if (mapped) job.fail(mapped);
      else throw err;
    }
  };
}
