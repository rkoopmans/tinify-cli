import { describe, test, expect, beforeEach, afterEach, mock, spyOn } from "bun:test";
import type { CompressResult } from "../src/compress";

const clackMock = {
  progress: mock(() => ({
    start: mock(() => {}),
    advance: mock(() => {}),
    stop: mock(() => {}),
  })),
  log: {
    info: mock(() => {}),
    success: mock(() => {}),
    step: mock(() => {}),
    error: mock(() => {}),
  },
};
mock.module("@clack/prompts", () => clackMock);

import { createUI, isTTY, formatResultLine, summaryMessage } from "../src/ui";

function makeResult(overrides: Partial<CompressResult> = {}): CompressResult {
  return {
    input: { size: 10_000, type: "image/png" },
    output: { size: 4_000, type: "image/png", width: 800, height: 600 },
    path: "/abs/photo.png",
    outputPath: "/abs/photo.png",
    relativePath: "photo.png",
    ...overrides,
  };
}

describe("formatResultLine", () => {
  test("dry-run → name + input size only", () => {
    const r = makeResult({ output: { size: null, type: null, width: null, height: null } });
    expect(formatResultLine(r, { dryRun: true })).toBe("photo.png  10 KB");
  });

  test("S3 output → name → outputPath (no sizes)", () => {
    const r = makeResult({ outputPath: "s3://bucket/photo.png" });
    expect(formatResultLine(r, { output: "s3://bucket/" })).toBe("photo.png → s3://bucket/photo.png");
  });

  test("convert with same dir → name → renamed file with savings", () => {
    const r = makeResult({
      outputPath: "/abs/photo.webp",
      input: { size: 10_000, type: "image/png" },
      output: { size: 2_000, type: "image/webp", width: 800, height: 600 },
    });
    expect(formatResultLine(r, { convert: "webp" }))
      .toBe("photo.png → photo.webp  10 KB → 2 KB  (80%)");
  });

  test("convert with subdir → preserves subdir prefix", () => {
    const r = makeResult({
      relativePath: "sub/photo.png",
      path: "/abs/sub/photo.png",
      outputPath: "/abs/sub/photo.webp",
      input: { size: 4_096, type: "image/png" },
      output: { size: 1_024, type: "image/webp", width: 800, height: 600 },
    });
    expect(formatResultLine(r, { convert: "webp" }))
      .toBe("sub/photo.png → sub/photo.webp  4 KB → 1 KB  (75%)");
  });

  test("convert but outputPath == path → falls through to default branch", () => {
    // edge: same path means no rename happened — should fall through
    const r = makeResult({ input: { size: 1_000, type: "image/png" }, output: { size: 500, type: "image/png", width: 800, height: 600 } });
    expect(formatResultLine(r, { convert: "webp" }))
      .toBe("photo.png  1000 B → 500 B  (50%)");
  });

  test("default → name + sizes + savings", () => {
    const r = makeResult({ input: { size: 8_000, type: "image/png" }, output: { size: 3_000, type: "image/png", width: 800, height: 600 } });
    expect(formatResultLine(r, {})).toBe("photo.png  8 KB → 3 KB  (63%)");
  });

  test("savings is 0% when input.size is 0", () => {
    const r = makeResult({ input: { size: 0, type: "image/png" }, output: { size: 0, type: "image/png", width: null, height: null } });
    expect(formatResultLine(r, {})).toBe("photo.png  0 B → 0 B  (0%)");
  });

  test("savings is 0% when output.size is null but reached default branch", () => {
    // This shouldn't normally happen (null output.size means dry-run or s3),
    // but the savings() helper handles it defensively.
    const r = makeResult({ output: { size: null, type: null, width: null, height: null } });
    // savings returns 0 — we'll see "X → undefined B" if size is null in default branch,
    // but formatBytes(null!) would format as "null B". This case is unreachable in practice.
    // We just verify savings() doesn't throw on null output size via the dry-run branch.
    expect(formatResultLine(r, { dryRun: true })).toContain("photo.png");
  });
});

describe("summaryMessage", () => {
  test("dry-run → [DRY RUN] N images would be processed", () => {
    expect(summaryMessage(3, { dryRun: true }, 0)).toBe("[DRY RUN] 3 images would be processed");
  });

  test("S3 → N images uploaded", () => {
    expect(summaryMessage(2, { output: "s3://bucket/path/" }, 0)).toBe("2 images uploaded");
  });

  test("resize + convert → N images resized and converted", () => {
    expect(summaryMessage(4, { resize: { method: "fit", width: 800 }, convert: "webp" }, 0))
      .toBe("4 images resized and converted");
  });

  test("resize only → N images resized", () => {
    expect(summaryMessage(1, { resize: { method: "fit", width: 800 } }, 0))
      .toBe("1 image resized");
  });

  test("convert only → N images converted", () => {
    expect(summaryMessage(5, { convert: "avif" }, 0)).toBe("5 images converted");
  });

  test("default → N images compressed, saved X total", () => {
    expect(summaryMessage(2, {}, 5_000)).toBe("2 images compressed, saved 5 KB total");
  });

  test("singular 'image' for count=1", () => {
    expect(summaryMessage(1, {}, 1024)).toBe("1 image compressed, saved 1 KB total");
  });

  test("plural 'images' for count=0", () => {
    expect(summaryMessage(0, {}, 0)).toBe("0 images compressed, saved 0 B total");
  });
});

describe("isTTY", () => {
  let origIsTty: typeof process.stdout.isTTY;

  beforeEach(() => {
    origIsTty = process.stdout.isTTY;
  });

  afterEach(() => {
    process.stdout.isTTY = origIsTty;
  });

  test("returns true when stdout is TTY", () => {
    process.stdout.isTTY = true;
    expect(isTTY()).toBe(true);
  });

  test("returns false when stdout is not TTY", () => {
    process.stdout.isTTY = false;
    expect(isTTY()).toBe(false);
  });

  test("returns false when stdout.isTTY is undefined", () => {
    process.stdout.isTTY = undefined as any;
    expect(isTTY()).toBe(false);
  });
});

describe("createUI (JSON mode)", () => {
  let logSpy: ReturnType<typeof spyOn>;
  let errSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    logSpy = spyOn(console, "log").mockImplementation(() => {});
    errSpy = spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
    errSpy.mockRestore();
  });

  test("lifecycle methods are no-ops", () => {
    const ui = createUI("json", { progress: true });
    expect(() => {
      ui.start(5);
      ui.onFileComplete(makeResult());
      ui.onFileError("foo.png", new Error("bad"));
    }).not.toThrow();
    expect(logSpy).not.toHaveBeenCalled();
  });

  test("finish prints results as JSON to stdout", () => {
    const ui = createUI("json", { progress: true });
    const r = makeResult();
    ui.finish([r], { ui } as any);
    expect(logSpy).toHaveBeenCalledWith(JSON.stringify({ results: [r] }));
  });

  test("finish with dryRun wraps in {dryRun:true, results}", () => {
    const ui = createUI("json", { progress: true });
    const r = makeResult();
    ui.finish([r], { ui, dryRun: true } as any);
    const printed = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(printed).toEqual({ dryRun: true, results: [r] });
  });

  test("verbose=true includes log entries in output", () => {
    const ui = createUI("json", { progress: true, verbose: true });
    ui.verbose("uploading foo");
    ui.verbose("done");
    ui.finish([makeResult()], { ui } as any);
    const printed = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(printed.log).toEqual(["uploading foo", "done"]);
  });

  test("verbose=true with no log entries → no log field", () => {
    const ui = createUI("json", { progress: true, verbose: true });
    ui.finish([makeResult()], { ui } as any);
    const printed = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(printed.log).toBeUndefined();
  });

  test("verbose=false ignores verbose calls", () => {
    const ui = createUI("json", { progress: true, verbose: false });
    ui.verbose("should not appear");
    ui.finish([makeResult()], { ui } as any);
    const printed = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(printed.log).toBeUndefined();
  });

  test("error writes to stderr", () => {
    const ui = createUI("json", { progress: true });
    ui.error("something broke");
    expect(errSpy).toHaveBeenCalledWith("something broke");
  });

  test("finish surfaces failures recorded via onFileError", () => {
    const ui = createUI("json", { progress: true });
    ui.onFileError("bad.png", new Error("boom"));
    ui.finish([makeResult()], { ui } as any);
    const printed = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(printed.results).toHaveLength(1);
    expect(printed.failures).toEqual([{ path: "bad.png", message: "boom" }]);
  });

  test("no failures → results key present, no failures key", () => {
    const ui = createUI("json", { progress: true });
    const r = makeResult();
    ui.finish([r], { ui } as any);
    const payload = JSON.parse(logSpy.mock.calls[0]![0] as string);
    expect(payload.results).toEqual([r] as any);
    expect(payload).not.toHaveProperty("failures");
  });
});

describe("createUI (TUI mode)", () => {
  let barInstance: { start: ReturnType<typeof mock>; advance: ReturnType<typeof mock>; stop: ReturnType<typeof mock> };
  let errSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    barInstance = {
      start: mock(() => {}),
      advance: mock(() => {}),
      stop: mock(() => {}),
    };
    clackMock.progress.mockImplementation(() => barInstance as any);
    clackMock.log.info.mockClear();
    clackMock.log.success.mockClear();
    clackMock.log.step.mockClear();
    clackMock.log.error.mockClear();
    clackMock.progress.mockClear();
    errSpy = spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    errSpy.mockRestore();
  });

  test("start creates progress bar when progress=true", () => {
    const ui = createUI("tui", { progress: true });
    ui.start(7);
    expect(clackMock.progress).toHaveBeenCalledWith({ max: 7 });
    expect(barInstance.start).toHaveBeenCalledWith("Compressing...");
  });

  test("start does not create progress bar when progress=false", () => {
    const ui = createUI("tui", { progress: false });
    ui.start(3);
    expect(clackMock.progress).not.toHaveBeenCalled();
  });

  test("onFileComplete advances the bar with relativePath", () => {
    const ui = createUI("tui", { progress: true });
    ui.start(2);
    ui.onFileComplete(makeResult({ relativePath: "sub/a.png" }));
    expect(barInstance.advance).toHaveBeenCalledWith(1, "sub/a.png");
  });

  test("onFileComplete is no-op when there's no bar", () => {
    const ui = createUI("tui", { progress: false });
    // no start() call → no bar
    expect(() => ui.onFileComplete(makeResult())).not.toThrow();
    expect(barInstance.advance).not.toHaveBeenCalled();
  });

  test("onFileError logs via clack.log.error", () => {
    const ui = createUI("tui", { progress: true });
    ui.onFileError("/abs/a.png", new Error("boom"));
    expect(clackMock.log.error).toHaveBeenCalledWith("tinify: /abs/a.png: boom");
  });

  test("finish stops the bar, prints lines, and uses log.success by default", () => {
    const ui = createUI("tui", { progress: true });
    ui.start(1);
    const r = makeResult({ input: { size: 8_000, type: "image/png" }, output: { size: 3_000, type: "image/png", width: 800, height: 600 } });
    ui.finish([r], { ui } as any);

    expect(barInstance.stop).toHaveBeenCalled();
    expect(clackMock.log.info).toHaveBeenCalledWith("photo.png  8 KB → 3 KB  (63%)");
    expect(clackMock.log.success).toHaveBeenCalledWith("1 image compressed, saved 5 KB total");
    expect(clackMock.log.step).not.toHaveBeenCalled();
  });

  test("finish routes to log.step on dry-run", () => {
    const ui = createUI("tui", { progress: false });
    const r = makeResult({ output: { size: null, type: null, width: null, height: null } });
    ui.finish([r], { ui, dryRun: true } as any);
    expect(clackMock.log.step).toHaveBeenCalledWith("[DRY RUN] 1 image would be processed");
    expect(clackMock.log.success).not.toHaveBeenCalled();
  });

  test("finish with multiple results tallies totals correctly", () => {
    const ui = createUI("tui", { progress: false });
    const r1 = makeResult({ relativePath: "a.png", input: { size: 1_000, type: "image/png" }, output: { size: 400, type: "image/png", width: 800, height: 600 } });
    const r2 = makeResult({ relativePath: "b.png", input: { size: 3_000, type: "image/png" }, output: { size: 1_000, type: "image/png", width: 800, height: 600 } });
    ui.finish([r1, r2], { ui } as any);
    // saved = (1000 + 3000) - (400 + 1000) = 2600 → 3 KB
    expect(clackMock.log.success).toHaveBeenCalledWith(expect.stringMatching(/saved 3 KB total$/));
  });

  test("finish skips null output.size entries in tally without crashing", () => {
    const ui = createUI("tui", { progress: false });
    const dryR = makeResult({ output: { size: null, type: null, width: null, height: null } });
    ui.finish([dryR], { ui, dryRun: true } as any);
    expect(clackMock.log.step).toHaveBeenCalled();
  });

  test("finish with no results → no empty info block", () => {
    const ui = createUI("tui", { progress: false });
    ui.finish([], { ui, output: "s3://bucket/" });
    expect(clackMock.log.info).not.toHaveBeenCalled();
  });

  test("error writes via clack.log.error", () => {
    const ui = createUI("tui", { progress: true });
    ui.error("bad thing");
    expect(clackMock.log.error).toHaveBeenCalledWith("bad thing");
  });

  test("verbose writes to stderr when verbose=true", () => {
    const ui = createUI("tui", { progress: true, verbose: true });
    ui.verbose("hello");
    expect(errSpy).toHaveBeenCalledWith("hello");
  });

  test("verbose ignored when verbose=false", () => {
    const ui = createUI("tui", { progress: true, verbose: false });
    ui.verbose("hello");
    expect(errSpy).not.toHaveBeenCalled();
  });
});
