import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type {
  CallToolResult,
  ServerNotification,
  ServerRequest,
} from "@modelcontextprotocol/sdk/types.js";

import {
  compressInPlaceSchema,
  compressParams,
  compressSchema,
  statusSchema,
  stopSchema,
} from "./args";
import type { CompressParams, CompressTool } from "./args";
import { ToolError } from "./errors";
import type { Job, Jobs } from "./jobs";
import { toolResult } from "./results";

export interface ServerDeps {
  jobs: Jobs<CompressParams>;
  account: () => Promise<CallToolResult>;
  waitMs: number;
  version: string;
  now?: () => number;
}

const INSTRUCTIONS =
  "Tinify compresses, converts and resizes images with the Tinify API. Compress calls spend credits, and dry_run: true is free. " +
  "tinify_compress writes results to output_dir; tinify_compress_in_place replaces the originals. Paths must be full paths. " +
  "A call waits about 40 seconds; if the job isn't finished it returns a job_id, and tinify_status with that job_id and the report's next_after as `after` waits for more. " +
  "Ending a call doesn't stop its job: only tinify_stop does.";

const WAIT_NOTE =
  "A call waits about 40 seconds. If the job is still running it returns the results so far and a job_id: pass it to tinify_status (with next_after as `after`) to keep waiting. Only tinify_stop stops a job; cancelling a call doesn't.";

const COMPRESS_DESCRIPTION =
  "Compresses images (PNG, JPEG, WebP, AVIF) with the Tinify API, optionally converting or resizing them, and writes the results to output_dir. " +
  "It spends credits: one per image, plus one for a resize and one for a conversion; a dry run (dry_run: true) is free. " +
  `Paths must be full paths; \`~\` is allowed. ${WAIT_NOTE}`;

const IN_PLACE_DESCRIPTION =
  "Compresses images (PNG, JPEG, WebP, AVIF) with the Tinify API and replaces the originals with the results; the originals are gone afterwards. " +
  "It spends credits: one per image, plus one for a resize; a dry run (dry_run: true) is free. " +
  `Paths must be full paths; \`~\` is allowed. ${WAIT_NOTE}`;

const STATUS_DESCRIPTION =
  "Reports on a compress job, waiting about 40 seconds for more results if it is still running. " +
  "Pass the job_id from a compress result (default: the latest job) and its next_after as `after` to get only new entries. " +
  "It spends no credits. Only tinify_stop stops a job.";

const STOP_DESCRIPTION =
  "Stops a compress job after the images in progress, and reports what was done. Images not yet started are left alone. " +
  "Takes the job_id from a compress result. Only this tool stops a job.";

const ACCOUNT_DESCRIPTION =
  "Reports the Tinify account: whether an API key is set and how many compressions this month have been used. It spends no credits.";

/** The shape of every tool failure: a stable code and a message, as data and as text. */
export function errorResult(err: unknown): CallToolResult {
  const error =
    err instanceof ToolError
      ? { code: err.code, message: err.message }
      : { code: "internal", message: err instanceof Error ? err.message : String(err) };
  return {
    isError: true,
    structuredContent: { error },
    content: [{ type: "text", text: `${error.code}: ${error.message}` }],
  };
}

export function createServer(deps: ServerDeps): McpServer {
  const { jobs, waitMs } = deps;
  const now = deps.now ?? Date.now;
  const server = new McpServer(
    { name: "tinify", version: deps.version },
    { instructions: INSTRUCTIONS },
  );

  type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>;
  type Handler<A> = (args: A, extra: Extra) => Promise<CallToolResult>;
  const safe =
    <A>(handler: Handler<A>): Handler<A> =>
    async (args, extra) => {
      try {
        return await handler(args, extra);
      } catch (err) {
        return errorResult(err);
      }
    };

  const waitFor = (job: Job, deadline: number, extra: Extra) => {
    // oxlint-disable-next-line no-underscore-dangle -- the protocol's name for it
    const token = extra._meta?.progressToken;
    const onProgress =
      token === undefined
        ? undefined
        : (progress: number, total: number) => {
            // A failed notification must not fail the call.
            extra
              .sendNotification({
                method: "notifications/progress",
                params: { progressToken: token, progress, total },
              })
              .catch(() => {});
          };
    return jobs.wait(job, deadline, extra.signal, onProgress);
  };

  const compress = (tool: CompressTool) =>
    safe(async (args, extra) => {
      const deadline = now() + waitMs;
      const params = compressParams(tool, args);
      const job = jobs.submit(params, params.dry_run);
      await waitFor(job, deadline, extra);
      return toolResult(jobs.report(job, 0));
    });

  server.registerTool(
    "tinify_compress",
    {
      title: "Compress images",
      description: COMPRESS_DESCRIPTION,
      inputSchema: compressSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    compress("tinify_compress"),
  );

  server.registerTool(
    "tinify_compress_in_place",
    {
      title: "Compress images in place",
      description: IN_PLACE_DESCRIPTION,
      inputSchema: compressInPlaceSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    compress("tinify_compress_in_place"),
  );

  server.registerTool(
    "tinify_status",
    {
      title: "Job status",
      description: STATUS_DESCRIPTION,
      inputSchema: statusSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    safe(async (args, extra) => {
      const deadline = now() + waitMs;
      const job = jobs.get(args.job_id);
      await waitFor(job, deadline, extra);
      return toolResult(jobs.report(job, args.after));
    }),
  );

  server.registerTool(
    "tinify_stop",
    {
      title: "Stop a job",
      description: STOP_DESCRIPTION,
      inputSchema: stopSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    safe(async (args) => toolResult(jobs.report(jobs.stop(args.job_id), 0))),
  );

  server.registerTool(
    "tinify_account",
    {
      title: "Account",
      description: ACCOUNT_DESCRIPTION,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async () => {
      try {
        return await deps.account();
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return server;
}
