import { expect, test } from "bun:test";

import type { CompressResult } from "@tinify/core/compress";

import { ToolError } from "../src/errors";
import { DEFAULT_LIMITS, Jobs } from "../src/jobs";
import type { Job, JobLimits, NewEntry } from "../src/jobs";

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
  reject: (err: unknown) => void;
}
function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
function nth<T>(items: T[], i: number): T {
  const item = items[i];
  if (item === undefined) throw new Error(`no item ${i}`);
  return item;
}
const tick = () => new Promise<void>((r) => setTimeout(r, 1));

/** A runner whose jobs finish when the test says so. */
function harness(limits: JobLimits = DEFAULT_LIMITS) {
  const clock = { t: 1_000_000 };
  const started: Array<{ job: Job; params: string; done: Deferred }> = [];
  const jobs = new Jobs<string>(
    (job, params) => {
      const done = deferred();
      started.push({ job, params, done });
      return done.promise;
    },
    limits,
    () => clock.t,
  );
  return { jobs, started, clock };
}

function result(over: { size?: number | null; input?: number; unchanged?: boolean } = {}) {
  const r: CompressResult = {
    input: { size: over.input ?? 1000, type: "image/png" },
    output: {
      size: over.size === undefined ? 400 : over.size,
      type: "image/png",
      width: 1,
      height: 1,
    },
    path: "/a.png",
    outputPath: "/a.png",
    relativePath: "a.png",
    ...(over.unchanged ? { unchanged: true as const } : {}),
  };
  return { kind: "result", result: r } as NewEntry;
}
const skip = (path: string): NewEntry => ({
  kind: "skipped",
  skipped: { path, outputPath: path, reason: "already-compressed" },
});
const failure = (path: string): NewEntry => ({
  kind: "failure",
  failure: { path, message: "bad" },
});

test("jobs run one at a time, in order", async () => {
  const { jobs, started } = harness();
  const a = jobs.submit("a", false);
  const b = jobs.submit("b", false);
  await tick();
  expect(a.id).toMatch(/^[0-9a-f]{8}$/);
  expect(started.map((s) => s.params)).toEqual(["a"]);
  expect(a.status).toBe("running");
  expect(b.status).toBe("queued");
  nth(started, 0).done.resolve();
  await tick();
  expect(a.status).toBe("done");
  expect(started.map((s) => s.params)).toEqual(["a", "b"]);
  expect(b.status).toBe("running");
  nth(started, 1).done.resolve();
  await tick();
  expect(b.status).toBe("done");
  expect(jobs.get()).toBe(b);
});

test("entries are numbered; a report after n returns only newer entries, failures first", async () => {
  const { jobs, started } = harness();
  const job = jobs.submit("a", false);
  await tick();
  job.add(result());
  job.add(failure("/f1"));
  job.add(skip("/s"));
  job.add(failure("/f2"));
  const all = jobs.report(job, 0);
  expect(all.results.map((e) => e.n)).toEqual([1]);
  expect(all.failures.map((e) => e.n)).toEqual([2, 4]);
  expect(all.skipped.map((e) => e.n)).toEqual([3]);
  expect(all.next_after).toBe(4);
  expect(all.omitted).toBe(0);
  const later = jobs.report(job, 2);
  expect(later.results).toEqual([]);
  expect(later.failures.map((e) => e.n)).toEqual([4]);
  expect(later.skipped.map((e) => e.n)).toEqual([3]);
  expect(later.totals.failed).toBe(2);
  expect(later.job_id).toBe(job.id);
  expect(later.status).toBe("running");
  expect("dryRun" in later).toBe(false);
  nth(started, 0).done.resolve();
});

test("the same after on an unchanged job gives the same report", async () => {
  const { jobs } = harness();
  const job = jobs.submit("a", true);
  await tick();
  job.add(result());
  job.add(failure("/f"));
  job.warn("careful");
  const one = jobs.report(job, 0);
  expect(jobs.report(job, 0)).toEqual(one);
  expect(one.dryRun).toBe(true);
  expect(one.warnings).toEqual(["careful"]);
});

test("5,000 entries: a report holds 100, omitted 4,900, totals count all 5,000", async () => {
  const { jobs } = harness();
  const job = jobs.submit("a", false);
  await tick();
  job.setImageCount(5000);
  for (let i = 0; i < 5000; i++) job.add(i === 4999 ? failure("/late") : result());
  const report = jobs.report(job, 0);
  expect(report.results.length + report.skipped.length + report.failures.length).toBe(100);
  // failures come first, so the late one survives the cap
  expect(report.failures.map((f) => f.n)).toEqual([5000]);
  expect(report.omitted).toBe(4900);
  expect(report.next_after).toBe(5000);
  expect(report.totals.compressed).toBe(4999);
  expect(report.totals.failed).toBe(1);
  expect(report.totals.images).toBe(5000);
  expect(jobs.report(job, 4950).omitted).toBe(0);
});

test("wait returns at the deadline while the job carries on", async () => {
  const { jobs, clock, started } = harness();
  const job = jobs.submit("a", false);
  await tick();
  const progress: Array<[number, number]> = [];
  job.setImageCount(3);
  const waiting = jobs.wait(job, clock.t + 5, undefined, (d, t) => progress.push([d, t]));
  job.add(result());
  clock.t += 10;
  await waiting;
  expect(progress).toEqual([[1, 3]]);
  expect(job.status).toBe("running");
  nth(started, 0).done.resolve();
});

test("wait resolves when the job ends, and leaves no listener behind", async () => {
  const { jobs, clock, started } = harness();
  const job = jobs.submit("a", false);
  await tick();
  const ac = new AbortController();
  let changes = 0;
  const waiting = jobs.wait(job, clock.t + 60_000, ac.signal);
  nth(started, 0).done.resolve();
  await waiting;
  expect(job.status).toBe("done");
  // a listener added after proves removal by counting calls on a probe
  const off = job.onChange(() => changes++);
  job.warn("x");
  expect(changes).toBe(1);
  off();
  job.warn("y");
  expect(changes).toBe(1);
  // already ended or past deadline: resolves at once
  await jobs.wait(job, clock.t + 60_000);
});

test("wait removes its onChange listener when the deadline passes", async () => {
  const { jobs, clock, started } = harness();
  const job = jobs.submit("a", false);
  await tick();
  const seen: number[] = [];
  const waiting = jobs.wait(job, clock.t + 1, undefined, (d) => seen.push(d));
  clock.t += 5;
  await waiting;
  job.add(result());
  expect(seen).toEqual([]);
  nth(started, 0).done.resolve();
});

test("an aborted wait doesn't stop the job", async () => {
  const { jobs, clock, started } = harness();
  const job = jobs.submit("a", false);
  await tick();
  const ac = new AbortController();
  const waiting = jobs.wait(job, clock.t + 60_000, ac.signal);
  ac.abort();
  await waiting;
  expect(job.stopSignal.aborted).toBe(false);
  expect(job.status).toBe("running");
  // an already aborted signal resolves at once too
  await jobs.wait(job, clock.t + 60_000, ac.signal);
  nth(started, 0).done.resolve();
});

test("a throwing listener doesn't break the job", async () => {
  const { jobs } = harness();
  const job = jobs.submit("a", false);
  await tick();
  job.onChange(() => {
    throw new Error("boom");
  });
  job.add(result());
  expect(jobs.report(job, 0).results.length).toBe(1);
});

test("stop: the running job's stopSignal aborts and it ends 'stopped'; a queued job never runs", async () => {
  const { jobs, started } = harness();
  const a = jobs.submit("a", false);
  const b = jobs.submit("b", false);
  const c = jobs.submit("c", false);
  await tick();
  expect(jobs.stop(b.id)).toBe(b);
  expect(b.status).toBe("stopped");
  expect(jobs.report(b, 0).stopped).toEqual({ reason: "stopped", notProcessed: 0 });
  jobs.stop(a.id);
  expect(a.stopSignal.aborted).toBe(true);
  expect(a.shutdownSignal.aborted).toBe(false);
  expect(a.status).toBe("running");
  nth(started, 0).done.resolve();
  await tick();
  expect(a.status).toBe("stopped");
  expect(started.map((s) => s.params)).toEqual(["a", "c"]);
  expect(c.status).toBe("running");
  nth(started, 1).done.resolve();
  await tick();
  expect(jobs.stop(c.id)).toBe(c);
  expect(c.status).toBe("done");
  expect(() => jobs.stop("nope")).toThrow(ToolError);
});

test("a runner's ToolError fails the job and the report carries it", async () => {
  const { jobs, started } = harness();
  const a = jobs.submit("a", false);
  const b = jobs.submit("b", false);
  await tick();
  nth(started, 0).done.reject(new ToolError("no-key", "no key"));
  await tick();
  expect(a.status).toBe("failed");
  expect(jobs.report(a, 0).error).toEqual({ code: "no-key", message: "no key" });
  nth(started, 1).done.reject(new Error("kaboom"));
  await tick();
  expect(jobs.report(b, 0).error).toEqual({ code: "internal", message: "kaboom" });
  expect(b.status).toBe("failed");
});

test("job.fail from the runner sets failed even when the runner returns", async () => {
  const { jobs, started } = harness();
  const a = jobs.submit("a", false);
  await tick();
  a.fail(new ToolError("monthly-limit", "limit"));
  nth(started, 0).done.resolve();
  await tick();
  expect(a.status).toBe("failed");
  expect(jobs.report(a, 0).error?.code).toBe("monthly-limit");
});

test("setStopped is reported", async () => {
  const { jobs, started } = harness();
  const a = jobs.submit("a", false);
  await tick();
  a.setStopped({ reason: "monthly-limit", notProcessed: 7 });
  nth(started, 0).done.resolve();
  await tick();
  expect(jobs.report(a, 0).stopped).toEqual({ reason: "monthly-limit", notProcessed: 7 });
});

test("queue-full past maxQueued; unknown-job for a made-up id; expired after keepFinishedMs", async () => {
  const { jobs, started, clock } = harness({ ...DEFAULT_LIMITS, maxQueued: 2 });
  const a = jobs.submit("a", false);
  jobs.submit("b", false);
  jobs.submit("c", false);
  await tick();
  try {
    jobs.submit("d", false);
    throw new Error("should throw");
  } catch (err) {
    expect((err as ToolError).code).toBe("queue-full");
    expect((err as ToolError).message).toContain("2");
    expect((err as ToolError).message).toContain("tinify_status");
    expect((err as ToolError).message).toContain("tinify_stop");
  }
  try {
    jobs.get("deadbeef");
    throw new Error("should throw");
  } catch (err) {
    expect((err as ToolError).code).toBe("unknown-job");
    expect((err as ToolError).message).toContain("restart");
    expect((err as ToolError).message).toContain("dry_run: true");
  }
  nth(started, 0).done.resolve();
  await tick();
  clock.t += DEFAULT_LIMITS.keepFinishedMs - 1;
  expect(jobs.get(a.id)).toBe(a);
  clock.t += 2;
  expect(() => jobs.get(a.id)).toThrow(ToolError);
  // running and queued jobs never expire
  clock.t += 10 * DEFAULT_LIMITS.keepFinishedMs;
  expect(jobs.get(nth(started, 1).job.id)).toBe(nth(started, 1).job);
});

test("an empty record has no latest job", () => {
  const { jobs } = harness();
  expect(() => jobs.get()).toThrow(ToolError);
});

test("the oldest finished jobs beyond maxJobs are dropped", async () => {
  const { jobs, started } = harness({ ...DEFAULT_LIMITS, maxJobs: 2 });
  const made: Job[] = [];
  for (let i = 0; i < 4; i++) {
    made.push(jobs.submit(String(i), false));
    await tick();
    nth(started, i).done.resolve();
    await tick();
  }
  expect(() => jobs.get(nth(made, 0).id)).toThrow(ToolError);
  expect(() => jobs.get(nth(made, 1).id)).toThrow(ToolError);
  expect(jobs.get(nth(made, 2).id)).toBe(nth(made, 2));
  expect(jobs.get(nth(made, 3).id)).toBe(nth(made, 3));
});

test("shutdown aborts the running job's shutdownSignal and ends queued jobs", async () => {
  const { jobs, started } = harness();
  const a = jobs.submit("a", false);
  const b = jobs.submit("b", false);
  await tick();
  const down = jobs.shutdown(1000);
  expect(a.shutdownSignal.aborted).toBe(true);
  expect(b.status).toBe("stopped");
  expect(jobs.report(b, 0).stopped?.reason).toBe("shutdown");
  expect(() => jobs.submit("c", false)).toThrow("the server is shutting down");
  nth(started, 0).done.resolve();
  await down;
  expect(started.length).toBe(1);
});

test("shutdown gives up after graceMs on a stuck runner", async () => {
  const { jobs } = harness();
  jobs.submit("a", false);
  await tick();
  const t0 = Date.now();
  await jobs.shutdown(10);
  expect(Date.now() - t0).toBeLessThan(500);
  await new Jobs<string>(async () => {}).shutdown();
});

test("totals: bytes and estimated compressions add up from results; unchanged counted apart", async () => {
  const { jobs } = harness();
  const job = jobs.submit("a", false);
  await tick();
  job.costPerImage = 2;
  job.compressionsThisMonth = 42;
  job.add(result({ input: 1000, size: 400 }));
  job.add(result({ input: 500, size: 500, unchanged: true }));
  job.add(result({ input: 900, size: null }));
  job.add(skip("/s"));
  job.add(failure("/f"));
  const t = jobs.report(job, 0).totals;
  expect(t).toEqual({
    images: 0,
    compressed: 2,
    unchanged: 1,
    skipped: 1,
    failed: 1,
    bytes_before: 1500,
    bytes_after: 900,
    bytes_saved: 600,
    estimated_compressions: 6,
    compressions_this_month: 42,
  });
});
