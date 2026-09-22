import { describe, test, expect, beforeEach, afterEach, mock } from "bun:test";
import { makeTinifyMock, mockUI, tempDir, cleanDir } from "./helpers";
import { writeFileSync, mkdirSync } from "fs";
import { join } from "path";

const tinifyMock = makeTinifyMock();
mock.module("tinify", () => tinifyMock);

import { compressFiles, formatBytes } from "../src/compress";
import type { ResolvedFile } from "../src/files";

// Stub for the S3 preflight so tests never touch the network.
const noPreflight = async () => {};

// Helper to create a temp file with a specific size
function createFile(path: string, sizeBytes: number) {
  const parent = path.substring(0, path.lastIndexOf("/"));
  mkdirSync(parent, { recursive: true });
  writeFileSync(path, Buffer.alloc(sizeBytes));
}

function resetMocks() {
  tinifyMock._source.convert.mockClear();
  tinifyMock._source.resize.mockClear();
  tinifyMock._source.store.mockClear();
  tinifyMock._source.result.mockClear();
  tinifyMock._result.toFile.mockClear();
  tinifyMock._result.extension.mockClear();
  tinifyMock._result.size.mockClear();
  tinifyMock._result.width.mockClear();
  tinifyMock._result.height.mockClear();
  tinifyMock._result.mediaType.mockClear();
  tinifyMock.default.fromFile.mockClear();
}

describe("compressFile (via compressFiles)", () => {
  let dir: string;
  let ui: ReturnType<typeof mockUI>;

  beforeEach(() => {
    dir = tempDir();
    ui = mockUI();
    resetMocks();
    // Default: result.size returns a smaller size than input
    tinifyMock._result.size.mockImplementation(() => Promise.resolve(3000));
    tinifyMock._result.mediaType.mockImplementation(() => Promise.resolve("image/png"));
  });

  afterEach(() => {
    cleanDir(dir);
  });

  function makeFile(name: string, size: number): ResolvedFile {
    const filePath = join(dir, name);
    createFile(filePath, size);
    return { filePath, relativePath: name };
  }

  test("basic — calls fromFile and result().toFile, returns API data", async () => {
    const file = makeFile("photo.png", 5000);
    tinifyMock._result.size.mockImplementation(() => Promise.resolve(3000));
    tinifyMock._result.toFile.mockImplementation(async (outPath: string) => {
      writeFileSync(outPath, Buffer.alloc(3000));
    });

    const { results } = await compressFiles([file], { ui });
    expect(tinifyMock.default.fromFile).toHaveBeenCalledWith(file.filePath);
    expect(tinifyMock._result.toFile).toHaveBeenCalledWith(file.filePath);

    expect(results[0]!.input.size).toBe(5000);
    expect(results[0]!.input.type).toBe("image/png");
    expect(results[0]!.output.size).toBe(3000);
    expect(results[0]!.output.type).toBe("image/png");
    expect(results[0]!.output.width).toBe(800);
    expect(results[0]!.output.height).toBe(600);
    expect(results[0]!.relativePath).toBe("photo.png");
  });

  test("--convert calls source.convert with correct type", async () => {
    const file = makeFile("photo.png", 1000);
    tinifyMock._result.extension.mockImplementation(() => Promise.resolve("webp"));
    tinifyMock._result.toFile.mockImplementation(async (outPath: string) => {
      writeFileSync(outPath, Buffer.alloc(800));
    });

    await compressFiles([file], { ui, convert: "webp" });
    expect(tinifyMock._source.convert).toHaveBeenCalledWith({ type: "image/webp" });
  });

  test("--convert=best uses */* type", async () => {
    const file = makeFile("photo.png", 1000);
    tinifyMock._result.extension.mockImplementation(() => Promise.resolve("webp"));
    tinifyMock._result.toFile.mockImplementation(async (outPath: string) => {
      writeFileSync(outPath, Buffer.alloc(800));
    });

    await compressFiles([file], { ui, convert: "best" });
    expect(tinifyMock._source.convert).toHaveBeenCalledWith({ type: "*/*" });
  });

  test("--output (local) — writes to output dir", async () => {
    const file = makeFile("photo.png", 1000);
    const outDir = join(dir, "output");
    tinifyMock._result.toFile.mockImplementation(async (outPath: string) => {
      mkdirSync(outPath.substring(0, outPath.lastIndexOf("/")), { recursive: true });
      writeFileSync(outPath, Buffer.alloc(800));
    });

    await compressFiles([file], { ui, output: outDir });
    expect(tinifyMock._result.toFile).toHaveBeenCalledWith(join(outDir, "photo.png"));
  });

  test("--output + --convert — output/name.newext", async () => {
    const file = makeFile("photo.png", 1000);
    const outDir = join(dir, "output");
    tinifyMock._result.extension.mockImplementation(() => Promise.resolve("avif"));
    tinifyMock._result.toFile.mockImplementation(async (outPath: string) => {
      mkdirSync(outPath.substring(0, outPath.lastIndexOf("/")), { recursive: true });
      writeFileSync(outPath, Buffer.alloc(800));
    });

    await compressFiles([file], { ui, output: outDir, convert: "avif" });
    expect(tinifyMock._result.toFile).toHaveBeenCalledWith(join(outDir, "photo.avif"));
  });

  test("--resize calls source.resize", async () => {
    const file = makeFile("photo.png", 1000);
    tinifyMock._result.toFile.mockImplementation(async (outPath: string) => {
      writeFileSync(outPath, Buffer.alloc(500));
    });
    tinifyMock._result.width.mockImplementation(() => Promise.resolve(800));
    tinifyMock._result.height.mockImplementation(() => Promise.resolve(600));

    const resize = { method: "fit" as const, width: 800, height: 600 };
    const { results } = await compressFiles([file], { ui, resize });
    expect(tinifyMock._source.resize).toHaveBeenCalledWith(resize);

    expect(results[0]!.output.width).toBe(800);
    expect(results[0]!.output.height).toBe(600);
  });

  test("--resize + --convert chains both", async () => {
    const file = makeFile("photo.png", 1000);
    tinifyMock._result.extension.mockImplementation(() => Promise.resolve("webp"));
    tinifyMock._result.toFile.mockImplementation(async (outPath: string) => {
      writeFileSync(outPath, Buffer.alloc(500));
    });

    await compressFiles([file], {
      ui,
      convert: "webp",
      resize: { method: "scale" as const, width: 400 },
    });
    expect(tinifyMock._source.convert).toHaveBeenCalled();
    expect(tinifyMock._source.resize).toHaveBeenCalled();
  });

  test("S3 — calls store with AWS config", async () => {
    const file = makeFile("photo.png", 1000);
    const origEnv = { ...process.env };
    process.env.AWS_ACCESS_KEY_ID = "AKID";
    process.env.AWS_SECRET_ACCESS_KEY = "SECRET";
    process.env.AWS_REGION = "eu-west-1";

    const { results } = await compressFiles([file], { ui, output: "s3://mybucket/images/" }, noPreflight);

    expect(tinifyMock._source.store).toHaveBeenCalledWith(
      expect.objectContaining({
        service: "s3",
        aws_access_key_id: "AKID",
        aws_secret_access_key: "SECRET",
        region: "eu-west-1",
        path: "mybucket/images/photo.png",
      })
    );

    expect(results[0]!.output.size).toBeNull();

    process.env.AWS_ACCESS_KEY_ID = origEnv.AWS_ACCESS_KEY_ID;
    process.env.AWS_SECRET_ACCESS_KEY = origEnv.AWS_SECRET_ACCESS_KEY;
    process.env.AWS_REGION = origEnv.AWS_REGION;
  });

  test("S3 — missing AWS creds throws before any tinify request", async () => {
    const file = makeFile("photo.png", 1000);
    const origKey = process.env.AWS_ACCESS_KEY_ID;
    const origSecret = process.env.AWS_SECRET_ACCESS_KEY;
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;

    await expect(
      compressFiles([file], { ui, output: "s3://bucket/path/" }, noPreflight)
    ).rejects.toThrow("AWS_ACCESS_KEY_ID");
    expect(tinifyMock.default.fromFile).not.toHaveBeenCalled();
    expect(ui.start).not.toHaveBeenCalled();

    process.env.AWS_ACCESS_KEY_ID = origKey;
    process.env.AWS_SECRET_ACCESS_KEY = origSecret;
  });

  describe("S3 with creds", () => {
    let origKey: string | undefined;
    let origSecret: string | undefined;

    beforeEach(() => {
      origKey = process.env.AWS_ACCESS_KEY_ID;
      origSecret = process.env.AWS_SECRET_ACCESS_KEY;
      process.env.AWS_ACCESS_KEY_ID = "AKID";
      process.env.AWS_SECRET_ACCESS_KEY = "SECRET";
    });

    afterEach(() => {
      process.env.AWS_ACCESS_KEY_ID = origKey;
      process.env.AWS_SECRET_ACCESS_KEY = origSecret;
      tinifyMock._source.store.mockImplementation(() => tinifyMock._meta as any);
    });

    test("preflight gets the bucket and creds; its failure throws before any tinify request", async () => {
      const file = makeFile("photo.png", 1000);
      const preflight = mock(async () => { throw new Error("S3 preflight failed: NoSuchBucket"); });

      await expect(
        compressFiles([file], { ui, output: "s3://mybucket/images/" }, preflight)
      ).rejects.toThrow("NoSuchBucket");
      expect(preflight).toHaveBeenCalledWith("mybucket", expect.objectContaining({ accessKeyId: "AKID", secretAccessKey: "SECRET" }));
      expect(tinifyMock.default.fromFile).not.toHaveBeenCalled();
    });

    test("dry-run skips the preflight", async () => {
      const file = makeFile("photo.png", 1000);
      const preflight = mock(async () => {});
      await compressFiles([file], { ui, output: "s3://mybucket/images/", dryRun: true }, preflight);
      expect(preflight).not.toHaveBeenCalled();
    });

    test("first upload fails → abort, remaining files never sent to tinify", async () => {
      const files = ["a.png", "b.png", "c.png"].map((n) => makeFile(n, 1000));
      tinifyMock._source.store.mockImplementation(() => { throw new Error("AccessDenied"); });

      const { results, failures } = await compressFiles(files, { ui, output: "s3://bucket/path/" }, noPreflight);

      expect(tinifyMock.default.fromFile).toHaveBeenCalledTimes(1);
      expect(results).toHaveLength(0);
      expect(failures).toEqual([{ path: "a.png", message: "AccessDenied" }]);
      expect(ui.error).toHaveBeenCalledWith(expect.stringContaining("aborting"));
      expect(ui.finish).toHaveBeenCalledTimes(1);
    });

    test("first upload succeeds → later failure does not abort the rest", async () => {
      const files = ["a.png", "b.png", "c.png", "d.png"].map((n) => makeFile(n, 1000));
      let calls = 0;
      tinifyMock._source.store.mockImplementation(() => {
        if (++calls === 2) throw new Error("boom");
        return tinifyMock._meta as any;
      });

      const { results, failures } = await compressFiles(files, { ui, output: "s3://bucket/path/" }, noPreflight);

      expect(tinifyMock.default.fromFile).toHaveBeenCalledTimes(4);
      expect(results).toHaveLength(3);
      expect(failures).toHaveLength(1);
      expect(ui.error).not.toHaveBeenCalled();
    });
  });

  test("input type inferred from extension", async () => {
    tinifyMock._result.toFile.mockImplementation(async (outPath: string) => {
      writeFileSync(outPath, Buffer.alloc(500));
    });

    const jpg = makeFile("photo.jpg", 1000);
    const webp = makeFile("photo.webp", 1000);

    const { results: results1 } = await compressFiles([jpg], { ui });
    expect(results1[0]!.input.type).toBe("image/jpeg");

    resetMocks();
    tinifyMock._result.size.mockImplementation(() => Promise.resolve(500));
    tinifyMock._result.mediaType.mockImplementation(() => Promise.resolve("image/webp"));
    tinifyMock._result.toFile.mockImplementation(async (outPath: string) => {
      writeFileSync(outPath, Buffer.alloc(500));
    });
    const { results: results2 } = await compressFiles([webp], { ui: mockUI() });
    expect(results2[0]!.input.type).toBe("image/webp");
  });

  test("two inputs converting to one output path — second fails, does not overwrite", async () => {
    // pic.avif and pic.jxl both convert to pic.webp: distinct images, one name.
    const avif = makeFile("pic.avif", 1000);
    const jxl = makeFile("pic.jxl", 1000);
    const written: string[] = [];
    tinifyMock._result.extension.mockImplementation(() => Promise.resolve("webp"));
    tinifyMock._result.toFile.mockImplementation(async (outPath: string) => {
      written.push(outPath);
      writeFileSync(outPath, Buffer.alloc(800));
    });

    const out = join(dir, "out");
    const { results, failures } = await compressFiles([avif, jxl], {
      ui,
      convert: "webp",
      output: out,
    });

    expect(results).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(failures[0]!.message).toContain("output collision");
    // The write happened exactly once — no image was clobbered.
    expect(written).toEqual([join(out, "pic.webp")]);
  });
});

describe("compressFiles output", () => {
  let dir: string;
  let ui: ReturnType<typeof mockUI>;

  beforeEach(() => {
    dir = tempDir();
    ui = mockUI();
    resetMocks();
    tinifyMock._result.size.mockImplementation(() => Promise.resolve(1500));
    tinifyMock._result.mediaType.mockImplementation(() => Promise.resolve("image/png"));
    tinifyMock._result.toFile.mockImplementation(async (outPath: string) => {
      writeFileSync(outPath, Buffer.alloc(1500));
    });
  });

  afterEach(() => {
    cleanDir(dir);
  });

  function makeFile(name: string, size: number): ResolvedFile {
    const filePath = join(dir, name);
    createFile(filePath, size);
    return { filePath, relativePath: name };
  }

  test("returns CompressResult array", async () => {
    const file = makeFile("photo.png", 2000);

    const { results } = await compressFiles([file], { ui });
    expect(Array.isArray(results)).toBe(true);
    expect(results[0]!.path).toBe(file.filePath);
  });

  test("calls ui.start, onFileComplete, and finish", async () => {
    const file = makeFile("photo.png", 2000);

    await compressFiles([file], { ui });
    expect(ui.start).toHaveBeenCalledWith(1);
    expect(ui.onFileComplete).toHaveBeenCalledTimes(1);
    expect(ui.finish).toHaveBeenCalledTimes(1);
  });

  test("finish called with correct results for convert", async () => {
    const file = makeFile("photo.png", 1000);
    tinifyMock._result.extension.mockImplementation(() => Promise.resolve("webp"));

    await compressFiles([file], { ui, convert: "webp" });
    expect(ui.finish).toHaveBeenCalledTimes(1);
    const [results, options] = (ui.finish as any).mock.calls[0];
    expect(results).toHaveLength(1);
    expect(options.convert).toBe("webp");
  });

  test("finish called with correct results for resize", async () => {
    const file = makeFile("photo.png", 1000);

    await compressFiles([file], {
      ui,
      resize: { method: "fit" as const, width: 800, height: 600 },
    });
    const [results, options] = (ui.finish as any).mock.calls[0];
    expect(results).toHaveLength(1);
    expect(options.resize).toBeDefined();
  });

  test("finish called with correct results for resize and convert", async () => {
    const file = makeFile("photo.png", 1000);
    tinifyMock._result.extension.mockImplementation(() => Promise.resolve("webp"));

    await compressFiles([file], {
      ui,
      convert: "webp",
      resize: { method: "fit" as const, width: 800 },
    });
    const [results, options] = (ui.finish as any).mock.calls[0];
    expect(results).toHaveLength(1);
    expect(options.convert).toBe("webp");
    expect(options.resize).toBeDefined();
  });

  test("finish called with correct results for S3 upload", async () => {
    const file = makeFile("photo.png", 1000);
    const origKey = process.env.AWS_ACCESS_KEY_ID;
    const origSecret = process.env.AWS_SECRET_ACCESS_KEY;
    process.env.AWS_ACCESS_KEY_ID = "AKID";
    process.env.AWS_SECRET_ACCESS_KEY = "SECRET";

    await compressFiles([file], { ui, output: "s3://bucket/path/" }, noPreflight);
    const [results, options] = (ui.finish as any).mock.calls[0];
    expect(results).toHaveLength(1);
    expect(options.output).toContain("s3://");

    process.env.AWS_ACCESS_KEY_ID = origKey;
    process.env.AWS_SECRET_ACCESS_KEY = origSecret;
  });

  test("batching — processes in groups of 2", async () => {
    const files: ResolvedFile[] = Array.from({ length: 6 }, (_, i) => {
      return makeFile(`photo${i}.png`, 100);
    });

    const { results } = await compressFiles(files, { ui });
    expect(tinifyMock.default.fromFile).toHaveBeenCalledTimes(6);
    expect(results).toHaveLength(6);
  });
});

describe("dry-run", () => {
  let dir: string;
  let ui: ReturnType<typeof mockUI>;

  beforeEach(() => {
    dir = tempDir();
    ui = mockUI();
    resetMocks();
  });

  afterEach(() => {
    cleanDir(dir);
  });

  function makeFile(name: string, size: number): ResolvedFile {
    const filePath = join(dir, name);
    createFile(filePath, size);
    return { filePath, relativePath: name };
  }

  test("dry-run does not call tinify API", async () => {
    const file = makeFile("photo.png", 5000);
    const { results } = await compressFiles([file], { ui, dryRun: true });

    expect(tinifyMock.default.fromFile).not.toHaveBeenCalled();
    expect(results[0]!.input.size).toBe(5000);
    expect(results[0]!.output.size).toBeNull();
  });

  test("dry-run returns correct input metadata", async () => {
    const file = makeFile("image.jpg", 3000);
    const { results } = await compressFiles([file], { ui, dryRun: true });

    expect(results[0]!.input.type).toBe("image/jpeg");
    expect(results[0]!.relativePath).toBe("image.jpg");
    expect(results[0]!.output).toEqual({ size: null, type: null, width: null, height: null });
  });

  test("dry-run calls ui.finish with dryRun option", async () => {
    const file = makeFile("photo.png", 1000);
    await compressFiles([file], { ui, dryRun: true });

    expect(ui.finish).toHaveBeenCalledTimes(1);
    const [, options] = (ui.finish as any).mock.calls[0];
    expect(options.dryRun).toBe(true);
  });
});

describe("verbose", () => {
  let dir: string;
  let ui: ReturnType<typeof mockUI>;

  beforeEach(() => {
    dir = tempDir();
    ui = mockUI();
    resetMocks();
    tinifyMock._result.size.mockImplementation(() => Promise.resolve(3000));
    tinifyMock._result.mediaType.mockImplementation(() => Promise.resolve("image/png"));
    tinifyMock._result.toFile.mockImplementation(async () => {});
  });

  afterEach(() => {
    cleanDir(dir);
  });

  function makeFile(name: string, size: number): ResolvedFile {
    const filePath = join(dir, name);
    createFile(filePath, size);
    return { filePath, relativePath: name };
  }

  test("verbose is called with upload and completion messages", async () => {
    const file = makeFile("photo.png", 5000);
    await compressFiles([file], { ui });

    expect(ui.verbose).toHaveBeenCalledWith(expect.stringContaining("Uploading photo.png"));
    expect(ui.verbose).toHaveBeenCalledWith(expect.stringContaining("Completed photo.png"));
  });

  test("verbose is called with convert message", async () => {
    const file = makeFile("photo.png", 1000);
    tinifyMock._result.extension.mockImplementation(() => Promise.resolve("webp"));

    await compressFiles([file], { ui, convert: "webp" });
    expect(ui.verbose).toHaveBeenCalledWith(expect.stringContaining("Converting photo.png to webp"));
  });

  test("verbose is called with resize message", async () => {
    const file = makeFile("photo.png", 1000);
    await compressFiles([file], { ui, resize: { method: "fit", width: 800, height: 600 } });
    expect(ui.verbose).toHaveBeenCalledWith(expect.stringContaining("Resizing photo.png: fit 800x600"));
  });
});

describe("per-file error isolation", () => {
  let dir: string;
  let ui: ReturnType<typeof mockUI>;

  beforeEach(() => {
    dir = tempDir();
    ui = mockUI();
    resetMocks();
    tinifyMock._result.size.mockImplementation(() => Promise.resolve(1500));
    tinifyMock._result.mediaType.mockImplementation(() => Promise.resolve("image/png"));
    tinifyMock._result.toFile.mockImplementation(async (outPath: string) => {
      writeFileSync(outPath, Buffer.alloc(1500));
    });
    tinifyMock.default.fromFile.mockImplementation(() => tinifyMock._source as any);
  });

  afterEach(() => {
    // Restore the shared fromFile mock so per-test overrides don't leak.
    tinifyMock.default.fromFile.mockImplementation(() => tinifyMock._source as any);
    cleanDir(dir);
  });

  function makeFile(name: string, size: number): ResolvedFile {
    const filePath = join(dir, name);
    createFile(filePath, size);
    return { filePath, relativePath: name };
  }

  test("one file throws → onFileError called, others complete, results only successes", async () => {
    const good = makeFile("good.png", 1000);
    const bad = makeFile("bad.png", 1000);
    tinifyMock.default.fromFile.mockImplementation((p?: string) => {
      if (p === bad.filePath) throw new Error("boom");
      return tinifyMock._source as any;
    });

    const { results, failures } = await compressFiles([good, bad], { ui });

    expect(results).toHaveLength(1);
    expect(results[0]!.relativePath).toBe("good.png");
    expect(failures).toEqual([{ path: "bad.png", message: "boom" }]);
    expect(ui.onFileError).toHaveBeenCalledTimes(1);
    expect(ui.onFileComplete).toHaveBeenCalledTimes(1);
  });

  test("all files fail → results empty, failures recorded, no throw", async () => {
    const a = makeFile("a.png", 1000);
    const b = makeFile("b.png", 1000);
    tinifyMock.default.fromFile.mockImplementation(() => {
      throw new Error("nope");
    });

    const { results, failures } = await compressFiles([a, b], { ui });

    expect(results).toHaveLength(0);
    expect(failures).toHaveLength(2);
  });

  test("mixed success/failure → finish summary reflects successes only", async () => {
    const good = makeFile("good.png", 2000);
    const bad = makeFile("bad.png", 2000);
    tinifyMock.default.fromFile.mockImplementation((p?: string) => {
      if (p === bad.filePath) throw new Error("boom");
      return tinifyMock._source as any;
    });

    await compressFiles([good, bad], { ui });

    const [finishResults] = (ui.finish as any).mock.calls[0];
    expect(finishResults).toHaveLength(1);
    expect(finishResults[0].relativePath).toBe("good.png");
  });
});

describe("formatBytes", () => {
  test("< 1024 → N B", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1)).toBe("1 B");
  });

  test(">= 1024 → N KB", () => {
    expect(formatBytes(1024)).toBe("1 KB");
    expect(formatBytes(1536)).toBe("2 KB");
    expect(formatBytes(1_048_575)).toBe("1024 KB");
  });

  test(">= 1_048_576 → N.N MB", () => {
    expect(formatBytes(1_048_576)).toBe("1.0 MB");
    expect(formatBytes(1_572_864)).toBe("1.5 MB");
    expect(formatBytes(10_485_760)).toBe("10.0 MB");
  });
});
