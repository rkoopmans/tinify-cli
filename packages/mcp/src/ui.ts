import type { UI } from "@tinify/core/compress";
import tinify from "tinify";

import { failureMessage, ToolError } from "./errors";
import type { Job } from "./jobs";

/** Feeds core's progress into a job. */
export function jobUI(job: Job, extraImages = 0): UI {
  const failed = new Set<string>();
  let limitReached = false;
  return {
    start: (fileCount) => job.setImageCount(fileCount + extraImages),
    onFileComplete: (result) => job.add({ kind: "result", result }),
    onFileSkipped: (skipped) => job.add({ kind: "skipped", skipped }),
    onFileError(filePath, error) {
      failed.add(filePath);
      job.add({ kind: "failure", failure: { path: filePath, message: failureMessage(error) } });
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
      // Failing ends the job, so it comes last: the report then lists every image.
      if (limitReached) {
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
