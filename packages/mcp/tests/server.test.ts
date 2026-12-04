import { afterEach, expect, test } from "bun:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { CompressResult } from "@tinify/core/compress";

import type { CompressParams } from "../src/args";
import { DEFAULT_LIMITS, Jobs } from "../src/jobs";
import type { Job, JobReport } from "../src/jobs";
import { createServer } from "../src/server";

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}
function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function image(name: string): CompressResult {
  return {
    input: { size: 1000, type: "image/png" },
    output: { size: 400, type: "image/png", width: 1, height: 1 },
    path: `/${name}`,
    outputPath: `/out/${name}`,
    relativePath: name,
  };
}

interface Started {
  job: Job;
  params: CompressParams;
  done: Deferred;
}

const account = async (): Promise<CallToolResult> => ({
  content: [{ type: "text", text: "acct" }],
});

const clients: Client[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
});

async function setup(waitMs: number) {
  const started: Started[] = [];
  const jobs = new Jobs<CompressParams>((job, params) => {
    const done = deferred();
    started.push({ job, params, done });
    job.stopSignal.addEventListener("abort", () => done.resolve());
    return done.promise;
  }, DEFAULT_LIMITS);
  const server = createServer({ jobs, account, waitMs, version: "9.9.9" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "c", version: "0" });
  clients.push(client);
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, jobs, started };
}

const COMPRESS = { paths: ["/a.png", "/b.png"], output_dir: "/out" };
const report = (res: unknown) => (res as CallToolResult).structuredContent as unknown as JobReport;
const call = (client: Client, name: string, args: Record<string, unknown>, options = {}) =>
  client.callTool({ name, arguments: args }, undefined, options);

test("lists the five tools with the annotations above", async () => {
  const { client } = await setup(50);
  const { tools } = await client.listTools();
  const annotations = Object.fromEntries(tools.map((t) => [t.name, t.annotations]));
  expect(Object.keys(annotations).toSorted()).toEqual(
    [
      "tinify_account",
      "tinify_compress",
      "tinify_compress_in_place",
      "tinify_stop",
      "tinify_status",
    ].toSorted(),
  );
  expect(annotations.tinify_compress).toEqual({
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  });
  expect(annotations.tinify_compress_in_place).toEqual({
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  });
  expect(annotations.tinify_status).toEqual({ readOnlyHint: true, openWorldHint: false });
  expect(annotations.tinify_stop).toEqual({
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  });
  expect(annotations.tinify_account).toEqual({ readOnlyHint: true, openWorldHint: true });
  for (const t of tools) expect(t.description).toBeTruthy();
  const text = (name: string) => tools.find((t) => t.name === name)?.description ?? "";
  for (const name of ["tinify_compress", "tinify_compress_in_place"]) {
    expect(text(name)).toContain("credit");
    expect(text(name)).toContain("dry_run");
    expect(text(name)).toContain("full path");
    expect(text(name)).toContain("job_id");
    expect(text(name)).toContain("tinify_status");
    expect(text(name)).toContain("tinify_stop");
  }
  expect(text("tinify_compress_in_place")).toContain("replaces");
  expect(client.getInstructions()).toContain("tinify_stop");
  expect(client.getInstructions()).toContain("job_id");
  expect(client.getServerVersion()?.version).toBe("9.9.9");
  const acct = await client.callTool({ name: "tinify_account", arguments: {} });
  expect((acct as CallToolResult).content).toEqual([{ type: "text", text: "acct" }]);
});

test("a quick job returns its whole result in one call", async () => {
  const { client, started } = await setup(5000);
  const pending = call(client, "tinify_compress", COMPRESS);
  await sleep(10);
  const run = started[0]!;
  run.job.setImageCount(2);
  run.job.add({ kind: "result", result: image("a.png") });
  run.job.add({ kind: "result", result: image("b.png") });
  run.done.resolve();
  const res = (await pending) as CallToolResult;
  expect(res.isError).toBeUndefined();
  const r = report(res);
  expect(r.status).toBe("done");
  expect(r.results).toHaveLength(2);
  expect(r.next_after).toBe(2);
  expect(run.params.tool).toBe("tinify_compress");
  expect(run.params.output_dir).toBe("/out");
});

test("a slow job returns job_id and results so far at the wait; tinify_status returns the rest", async () => {
  const { client, started } = await setup(50);
  const pending = call(client, "tinify_compress_in_place", { paths: ["/a.png", "/b.png"] });
  await sleep(10);
  const run = started[0]!;
  expect(run.params.tool).toBe("tinify_compress_in_place");
  run.job.setImageCount(2);
  run.job.add({ kind: "result", result: image("a.png") });
  const first = report(await pending);
  expect(first.status).toBe("running");
  expect(first.job_id).toBe(run.job.id);
  expect(first.results).toHaveLength(1);
  expect(first.next_after).toBe(1);

  const waiting = call(client, "tinify_status", { job_id: first.job_id, after: first.next_after });
  await sleep(10);
  run.job.add({ kind: "result", result: image("b.png") });
  run.done.resolve();
  const second = report(await waiting);
  expect(second.status).toBe("done");
  expect(second.results.map((r) => r.relativePath)).toEqual(["b.png"]);
});

test("the wait counts time spent in the queue", async () => {
  const { client, started } = await setup(150);
  const first = call(client, "tinify_compress", COMPRESS);
  await sleep(10);
  expect(started).toHaveLength(1);
  const t0 = Date.now();
  const queued = report(await call(client, "tinify_compress", COMPRESS));
  const elapsed = Date.now() - t0;
  expect(queued.status).toBe("queued");
  expect(elapsed).toBeGreaterThanOrEqual(130);
  expect(elapsed).toBeLessThan(400);
  expect(started).toHaveLength(1);
  started[0]!.done.resolve();
  await first;
});

test("a cancelled call doesn't stop its job", async () => {
  const { client, started } = await setup(5000);
  const controller = new AbortController();
  const pending = call(client, "tinify_compress", COMPRESS, { signal: controller.signal });
  await sleep(10);
  controller.abort();
  await expect(pending).rejects.toBeDefined();
  await sleep(10);
  const run = started[0]!;
  expect(run.job.status).toBe("running");
  expect(run.job.stopSignal.aborted).toBe(false);
  const status = call(client, "tinify_status", { job_id: run.job.id });
  await sleep(10);
  run.done.resolve();
  expect(report(await status).status).toBe("done");
});

test("tinify_stop stops the job; a cancelled tinify_status doesn't", async () => {
  const { client, started } = await setup(5000);
  const first = call(client, "tinify_compress", COMPRESS);
  await sleep(10);
  const run = started[0]!;

  const controller = new AbortController();
  const status = call(client, "tinify_status", {}, { signal: controller.signal });
  await sleep(10);
  controller.abort();
  await expect(status).rejects.toBeDefined();
  expect(run.job.stopSignal.aborted).toBe(false);

  const t0 = Date.now();
  const stopped = report(await call(client, "tinify_stop", { job_id: run.job.id }));
  expect(Date.now() - t0).toBeLessThan(1000);
  expect(run.job.stopSignal.aborted).toBe(true);
  expect(["running", "stopped"]).toContain(stopped.status);
  const after = report(await first);
  expect(after.status).toBe("stopped");
});

test("progress notifications arrive while waiting", async () => {
  const { client, started } = await setup(5000);
  const seen: Array<{ progress: number; total?: number }> = [];
  const pending = call(client, "tinify_compress", COMPRESS, {
    onprogress: (p: { progress: number; total?: number }) => seen.push(p),
  });
  await sleep(10);
  const run = started[0]!;
  run.job.setImageCount(2);
  run.job.add({ kind: "result", result: image("a.png") });
  await sleep(10);
  run.job.add({ kind: "result", result: image("b.png") });
  await sleep(10);
  run.done.resolve();
  await pending;
  expect(seen.map((p) => [p.progress, p.total])).toEqual([
    [1, 2],
    [2, 2],
  ]);
});

test("an argument error is a tool error naming the parameter, with code", async () => {
  const { client, started } = await setup(50);
  const res = (await call(client, "tinify_compress", { paths: ["/a.png"] })) as CallToolResult;
  expect(res.isError).toBe(true);
  const error = (res.structuredContent as { error: { code: string; message: string } }).error;
  expect(error.code).toBe("invalid-arguments");
  expect(error.message).toContain("output_dir");
  expect(res.content).toEqual([{ type: "text", text: `invalid-arguments: ${error.message}` }]);
  expect(started).toHaveLength(0);

  const unknown = (await call(client, "tinify_compress_in_place", {
    paths: ["/a.png"],
    output_dir: "/out",
  }).catch((e: unknown) => e)) as CallToolResult | Error;
  expect(unknown instanceof Error || unknown.isError === true).toBe(true);
  expect(started).toHaveLength(0);
});

test("tinify_status for an unknown job: unknown-job", async () => {
  const { client } = await setup(50);
  const none = (await call(client, "tinify_status", {})) as CallToolResult;
  expect(none.isError).toBe(true);
  expect((none.structuredContent as { error: { code: string } }).error.code).toBe("unknown-job");
  expect(JSON.stringify(none.content)).toContain("there is no job yet");
  const res = (await call(client, "tinify_status", { job_id: "nope" })) as CallToolResult;
  expect(res.isError).toBe(true);
  expect((res.structuredContent as { error: { code: string } }).error.code).toBe("unknown-job");
  const stop = (await call(client, "tinify_stop", { job_id: "nope" })) as CallToolResult;
  expect((stop.structuredContent as { error: { code: string } }).error.code).toBe("unknown-job");
});
