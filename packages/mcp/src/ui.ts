import { failedAfterUpload, type UI } from "@tinify/core/compress";
import tinify from "tinify";

import { failureMessage, ToolError } from "./errors";
import type { Job } from "./jobs";

/**
 * Feeds core's progress into a job. `compressionsThisMonth` is the client's count, for a
 * job that ends at the monthly limit: unknown in a dry run, which makes no request.
 */
export function jobUI(
  job: Job,
  extraImages = 0,
  compressionsThisMonth?: () => number | undefined,
): UI {
  const failed = new Set<string>();
  let limitReached = false;
  return {
    start: (fileCount) => job.setImageCount(fileCount + extraImages),
    onFileComplete: (result) => job.add({ kind: "result", result }),
    onFileSkipped: (skipped) => job.add({ kind: "skipped", skipped }),
    onFileError(filePath, error) {
      failed.add(filePath);
      job.add({
        kind: "failure",
        failure: { path: filePath, message: failureMessage(error) },
        // Uploaded and compressed, then refused: it used credits all the same.
        ...(failedAfterUpload(error) ? { afterUpload: true as const } : {}),
      });
      if (error instanceof tinify.AccountError && error.status === 429) limitReached = true;
    },
    async finish(summary) {
      // Core adds "not processed" failures to the summary without reporting them one by one.
      for (const failure of summary.failures) {
        if (failed.has(failure.path)) continue;
        failed.add(failure.path);
        job.add({ kind: "failure", failure });
      }
      if (summary.stopped) job.setStopped(summary.stopped);
      // Failing ends the job, and the report made then is the call's, so it comes last:
      // the report lists every image, and this month's compressions.
      if (limitReached) {
        if (compressionsThisMonth) job.compressionsThisMonth = compressionsThisMonth() ?? null;
        job.fail(
          new ToolError(
            "monthly-limit",
            "the API key's monthly compression limit is reached. Raise it at https://tinypng.com/dashboard/api, or wait for the next month.",
          ),
        );
      }
    },
    warn: (message) => job.warn(message),
    error: (message) => job.warn(message),
    verbose: () => {},
  };
}
