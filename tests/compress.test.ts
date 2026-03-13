import { describe, test, expect, beforeEach, afterEach, mock } from "bun:test";
import { makeTinifyMock, mockUI, tempDir, cleanDir } from "./helpers";
import { writeFileSync, mkdirSync } from "fs";
import { join } from "path";

const tinifyMock = makeTinifyMock();
mock.module("tinify", () => tinifyMock);

import { compressFiles, formatBytes } from "../src/compress";
import type { ResolvedFile } from "../src/files";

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

    const results = await compressFiles([file], { ui });
    expect(tinifyMock.default.fromFile).toHaveBeenCalledWith(file.filePath);
    expect(tinifyMock._result.toFile).toHaveBeenCalledWith(file.filePath);

    expect(results[0].input.size).toBe(5000);
    expect(results[0].input.type).toBe("image/png");
    expect(results[0].output.size).toBe(3000);
    expect(results[0].output.type).toBe("image/png");
    expect(results[0].output.width).toBe(800);
    expect(results[0].output.height).toBe(600);
    expect(results[0].relativePath).toBe("photo.png");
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
    const results = await compressFiles([file], { ui, resize });
    expect(tinifyMock._source.resize).toHaveBeenCalledWith(resize);

    expect(results[0].output.width).toBe(800);
    expect(results[0].output.height).toBe(600);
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

    const results = await compressFiles([file], { ui, output: "s3://mybucket/images/" });

    expect(tinifyMock._source.store).toHaveBeenCalledWith(
      expect.objectContaining({
        service: "s3",
        aws_access_key_id: "AKID",
        aws_secret_access_key: "SECRET",
        region: "eu-west-1",
        path: "mybucket/images/photo.png",
      })
    );

    expect(results[0].output.size).toBeNull();

    process.env.AWS_ACCESS_KEY_ID = origEnv.AWS_ACCESS_KEY_ID;
    process.env.AWS_SECRET_ACCESS_KEY = origEnv.AWS_SECRET_ACCESS_KEY;
    process.env.AWS_REGION = origEnv.AWS_REGION;
  });

  test("S3 — throws on missing AWS creds", async () => {
    const file = makeFile("photo.png", 1000);
    const origKey = process.env.AWS_ACCESS_KEY_ID;
    const origSecret = process.env.AWS_SECRET_ACCESS_KEY;
    delete process.env.AWS_ACCESS_KEY_ID;
    delete process.env.AWS_SECRET_ACCESS_KEY;

    await expect(compressFiles([file], { ui, output: "s3://bucket/path/" })).rejects.toThrow(
      "AWS_ACCESS_KEY_ID"
    );

    process.env.AWS_ACCESS_KEY_ID = origKey;
    process.env.AWS_SECRET_ACCESS_KEY = origSecret;
  });

  test("input type inferred from extension", async () => {
    tinifyMock._result.toFile.mockImplementation(async (outPath: string) => {
      writeFileSync(outPath, Buffer.alloc(500));
    });

    const jpg = makeFile("photo.jpg", 1000);
    const webp = makeFile("photo.webp", 1000);

    const results1 = await compressFiles([jpg], { ui });
    expect(results1[0].input.type).toBe("image/jpeg");

    resetMocks();
    tinifyMock._result.size.mockImplementation(() => Promise.resolve(500));
    tinifyMock._result.mediaType.mockImplementation(() => Promise.resolve("image/webp"));
    tinifyMock._result.toFile.mockImplementation(async (outPath: string) => {
      writeFileSync(outPath, Buffer.alloc(500));
    });
    const results2 = await compressFiles([webp], { ui: mockUI() });
    expect(results2[0].input.type).toBe("image/webp");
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

    const results = await compressFiles([file], { ui });
    expect(Array.isArray(results)).toBe(true);
    expect(results[0].path).toBe(file.filePath);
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

    await compressFiles([file], { ui, output: "s3://bucket/path/" });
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

    const results = await compressFiles(files, { ui });
    expect(tinifyMock.default.fromFile).toHaveBeenCalledTimes(6);
    expect(results).toHaveLength(6);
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
