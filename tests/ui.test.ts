import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import { join } from "node:path";

import { clackMock, resetClackMock, silenceConsole } from "./helpers";

mock.module("@clack/prompts", () => clackMock);

import type { CompressResult, FileFailure } from "../src/compress";
import { parseOutputTarget } from "../src/output";
import { createUI, formatResultLine, ignoreBrokenPipe, isTTY, summaryMessage } from "../src/ui";

const inPlace = parseOutputTarget(undefined);
const toS3 = parseOutputTarget("s3://bucket/");
const NO_OUTPUT = { size: null, type: null, width: null, height: null };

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

const sized = (input: number, output: number) => ({
  input: { size: input, type: "image/png" },
  output: { size: output, type: "image/png", width: 800, height: 600 },
});

describe("formatResultLine", () => {
  test("compressed → sizes and savings", () => {
    expect(formatResultLine(makeResult(sized(8_000, 3_000)), { output: inPlace })).toBe(
      "photo.png  8 KB → 3 KB  (63%)",
    );
  });

  test("converted → new name, sizes and savings", () => {
    const r = makeResult({ outputPath: "/abs/photo.webp", ...sized(10_000, 2_000) });
    expect(formatResultLine(r, { output: inPlace })).toBe(
      "photo.png → photo.webp  10 KB → 2 KB  (80%)",
    );
  });

  test("converted in a subfolder → keeps the subfolder in the new name", () => {
    // Relative paths use the OS's separator, as resolveFiles makes them.
    const r = makeResult({
      relativePath: join("sub", "photo.png"),
      path: "/abs/sub/photo.png",
      outputPath: "/out/sub/photo.webp",
      ...sized(4_096, 1_024),
    });
    expect(formatResultLine(r, { output: inPlace })).toBe(
      `${join("sub", "photo.png")} → ${join("sub", "photo.webp")}  4 KB → 1 KB  (75%)`,
    );
  });

  test("written to another folder under the same name → no arrow", () => {
    const r = makeResult({ outputPath: "/out/photo.png", ...sized(8_000, 3_000) });
    expect(formatResultLine(r, { output: inPlace })).toBe("photo.png  8 KB → 3 KB  (63%)");
  });

  test("S3 → destination URL, no sizes", () => {
    const r = makeResult({ outputPath: "s3://bucket/photo.png", output: NO_OUTPUT });
    expect(formatResultLine(r, { output: toS3 })).toBe("photo.png → s3://bucket/photo.png");
  });

  test("0-byte input → 0% savings instead of NaN", () => {
    expect(formatResultLine(makeResult(sized(0, 0)), { output: inPlace })).toBe(
      "photo.png  0 B → 0 B  (0%)",
    );
  });

  test("no output size outside a dry run → input size only, never 'null B'", () => {
    const line = formatResultLine(makeResult({ output: NO_OUTPUT }), { output: inPlace });
    expect(line).toBe("photo.png  10 KB");
  });

  describe("dry run", () => {
    const dryRun = true;

    test("→ name and input size", () => {
      const r = makeResult({ output: NO_OUTPUT });
      expect(formatResultLine(r, { dryRun, output: inPlace })).toBe("photo.png  10 KB");
    });

    test("converting → the planned name", () => {
      const r = makeResult({ outputPath: "/abs/photo.jxl", output: NO_OUTPUT });
      expect(formatResultLine(r, { dryRun, output: inPlace })).toBe("photo.png → photo.jxl  10 KB");
    });

    test("--convert=best → says the API picks the format", () => {
      const r = makeResult({ outputPath: null, output: NO_OUTPUT });
      expect(formatResultLine(r, { dryRun, output: inPlace })).toBe(
        "photo.png → (format chosen by Tinify)  10 KB",
      );
    });

    test("S3 → planned URL and input size", () => {
      const r = makeResult({ outputPath: "s3://bucket/photo.png", output: NO_OUTPUT });
      expect(formatResultLine(r, { dryRun, output: toS3 })).toBe(
        "photo.png → s3://bucket/photo.png  10 KB",
      );
    });
  });
});

describe("summaryMessage", () => {
  test.each([
    [3, { dryRun: true, output: inPlace }, 0, "[DRY RUN] 3 images would be processed"],
    [2, { output: toS3 }, 0, "2 images uploaded"],
    [
      4,
      { output: inPlace, resize: { method: "fit" as const, width: 800 }, convert: "webp" as const },
      0,
      "4 images resized and converted",
    ],
    [1, { output: inPlace, resize: { method: "fit" as const, width: 800 } }, 0, "1 image resized"],
    [5, { output: inPlace, convert: "avif" as const }, 0, "5 images converted"],
    [2, { output: inPlace }, 5_000, "2 images compressed, saved 5 KB total"],
    [1, { output: inPlace }, 1024, "1 image compressed, saved 1 KB total"],
    [0, { output: inPlace }, 0, "0 images compressed, saved 0 B total"],
  ])("%d images, %o → %s", (count, options, saved, expected) => {
    expect(summaryMessage(count, options, saved)).toBe(expected);
  });
});

describe("isTTY", () => {
  let original: typeof process.stdout.isTTY;
  beforeEach(() => {
    original = process.stdout.isTTY;
  });
  afterEach(() => {
    process.stdout.isTTY = original;
  });

  test("follows process.stdout.isTTY, treating undefined as false", () => {
    process.stdout.isTTY = true;
    expect(isTTY()).toBe(true);
    process.stdout.isTTY = undefined as never;
    expect(isTTY()).toBe(false);
  });
});

describe("JSON mode", () => {
  let consoleSpy: ReturnType<typeof silenceConsole>;
  let write: ReturnType<typeof spyOn<typeof process.stdout, "write">>;
  const failure: FileFailure = { path: "bad.png", message: "boom" };

  beforeEach(() => {
    consoleSpy = silenceConsole();
    write = spyOn(process.stdout, "write").mockImplementation(() => true);
  });
  afterEach(() => {
    consoleSpy.restore();
    write.mockRestore();
  });

  // The report is one line on stdout, written with process.stdout.write.
  const printed = () => {
    const text = write.mock.calls[0]![0] as string;
    expect(text.endsWith("\n")).toBe(true);
    return JSON.parse(text);
  };

  test("prints nothing until finish", () => {
    const ui = createUI("json", { progress: true });
    ui.start(5);
    ui.onFileComplete(makeResult());
    ui.onFileError("foo.png", new Error("bad"));
    expect(write).not.toHaveBeenCalled();
    expect(consoleSpy.log).not.toHaveBeenCalled();
  });

  test("finish prints {results} — no failures key when nothing failed", () => {
    const r = makeResult();
    createUI("json", { progress: true }).finish(
      { results: [r], failures: [] },
      { output: inPlace },
    );
    expect(printed()).toEqual({ results: [r] });
  });

  test("dry run adds dryRun: true", () => {
    const r = makeResult();
    createUI("json", { progress: true }).finish(
      { results: [r], failures: [] },
      { dryRun: true, output: inPlace },
    );
    expect(printed()).toEqual({ dryRun: true, results: [r] });
  });

  test("failures (including files never processed) are printed as given", () => {
    const skipped = { path: "c.png", message: "not processed: stopped" };
    createUI("json", { progress: true }).finish(
      { results: [], failures: [failure, skipped] },
      { output: inPlace },
    );
    expect(printed()).toEqual({ results: [], failures: [failure, skipped] });
  });

  test("--verbose adds the log, only when there is one", () => {
    const ui = createUI("json", { progress: true, verbose: true });
    ui.verbose("uploading foo");
    ui.verbose("done");
    ui.finish({ results: [], failures: [] }, { output: inPlace });
    expect(printed().log).toEqual(["uploading foo", "done"]);

    write.mockClear();
    createUI("json", { progress: true, verbose: true }).finish(
      { results: [], failures: [] },
      { output: inPlace },
    );
    expect(printed()).not.toHaveProperty("log");
  });

  test("without --verbose, verbose messages are dropped", () => {
    const ui = createUI("json", { progress: true });
    ui.verbose("should not appear");
    ui.finish({ results: [], failures: [] }, { output: inPlace });
    expect(printed()).not.toHaveProperty("log");
  });

  test("error and warn write to stderr", () => {
    createUI("json", { progress: true }).error("something broke");
    createUI("json", { progress: true }).warn("heads up");
    expect(consoleSpy.error.mock.calls).toEqual([["something broke"], ["heads up"]]);
  });
});

describe("TUI mode", () => {
  const bar = { start: mock(() => {}), advance: mock(() => {}), stop: mock(() => {}) };

  beforeEach(() => {
    resetClackMock();
    for (const fn of Object.values(bar)) fn.mockClear();
    clackMock.progress.mockImplementation(() => bar);
  });

  test("start shows a progress bar sized to the file count", () => {
    createUI("tui", { progress: true }).start(7);
    expect(clackMock.progress).toHaveBeenCalledWith({ max: 7 });
    expect(bar.start).toHaveBeenCalledWith("Compressing...");
  });

  test("--no-progress → no bar, and completing files is still fine", () => {
    const ui = createUI("tui", { progress: false });
    ui.start(3);
    ui.onFileComplete(makeResult());
    expect(clackMock.progress).not.toHaveBeenCalled();
  });

  test("completed and failed files both advance the bar", () => {
    const ui = createUI("tui", { progress: true });
    ui.start(2);
    ui.onFileComplete(makeResult({ relativePath: "sub/a.png" }));
    ui.onFileError("b.png", new Error("boom"));
    expect(bar.advance).toHaveBeenCalledWith(1, "sub/a.png");
    expect(bar.advance).toHaveBeenCalledWith(1, "b.png");
    expect(clackMock.log.error).toHaveBeenCalledWith("tinify: b.png: boom");
  });

  test("finish stops the bar, lists results, and totals the savings", () => {
    const ui = createUI("tui", { progress: true });
    ui.start(2);
    const a = makeResult({ relativePath: "a.png", ...sized(1_000, 400) });
    const b = makeResult({ relativePath: "b.png", ...sized(3_000, 1_000) });
    ui.finish({ results: [a, b], failures: [] }, { output: inPlace });

    expect(bar.stop).toHaveBeenCalled();
    expect(clackMock.log.info).toHaveBeenCalledWith(
      "a.png  1000 B → 400 B  (60%)\nb.png  3 KB → 1000 B  (67%)",
    );
    // (1000 - 400) + (3000 - 1000) = 2600 B
    expect(clackMock.log.success).toHaveBeenCalledWith("2 images compressed, saved 3 KB total");
    expect(clackMock.log.warn).not.toHaveBeenCalled();
  });

  test("finish reports how many files failed", () => {
    createUI("tui", { progress: false }).finish(
      { results: [], failures: [failureOf("a.png"), failureOf("b.png")] },
      { output: inPlace },
    );
    expect(clackMock.log.warn).toHaveBeenCalledWith("2 files failed");
    expect(clackMock.log.info).not.toHaveBeenCalled();
  });

  test("dry run → summary as a step, not a success", () => {
    createUI("tui", { progress: false }).finish(
      { results: [makeResult({ output: NO_OUTPUT })], failures: [] },
      { dryRun: true, output: inPlace },
    );
    expect(clackMock.log.step).toHaveBeenCalledWith("[DRY RUN] 1 image would be processed");
    expect(clackMock.log.success).not.toHaveBeenCalled();
  });

  test("error → clack.log.error; warn → clack.log.warn; verbose → stderr only with --verbose", () => {
    const errSpy = spyOn(console, "error").mockImplementation(() => {});
    createUI("tui", { progress: true }).error("bad thing");
    expect(clackMock.log.error).toHaveBeenCalledWith("bad thing");
    createUI("tui", { progress: true }).warn("heads up");
    expect(clackMock.log.warn).toHaveBeenCalledWith("heads up");

    createUI("tui", { progress: true }).verbose("quiet");
    createUI("tui", { progress: true, verbose: true }).verbose("loud");
    expect(errSpy.mock.calls).toEqual([["loud"]]);
    errSpy.mockRestore();
  });
});

function failureOf(path: string): FileFailure {
  return { path, message: "boom" };
}

const writeError = (code: string) => Object.assign(new Error(`write ${code}`), { code });

describe("ignoreBrokenPipe", () => {
  // EOF is how libuv reports a closed pipe on Windows (ERROR_BROKEN_PIPE).
  test.each(["EPIPE", "EOF"])("a reader that went away (%s) is not an error", (code) => {
    const stream = new EventEmitter();
    ignoreBrokenPipe(stream);
    expect(() => stream.emit("error", writeError(code))).not.toThrow();
  });

  test("other write errors still are", () => {
    const stream = new EventEmitter();
    ignoreBrokenPipe(stream);
    expect(() => stream.emit("error", writeError("EIO"))).toThrow("write EIO");
  });
});
