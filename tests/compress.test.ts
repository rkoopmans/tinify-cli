import { describe, test, expect, beforeEach, afterEach, spyOn, mock } from "bun:test";
import { makeTinifyMock, tempDir, cleanDir } from "./helpers";
import { writeFileSync, mkdirSync } from "fs";
import { join } from "path";

const tinifyMock = makeTinifyMock();
mock.module("tinify", () => tinifyMock);

import { compressFiles, formatBytes } from "../src/compress";
import type { CompressOptions } from "../src/compress";
import type { ResolvedFile } from "../src/files";

// Helper to create a temp file with a specific size
function createFile(path: string, sizeBytes: number) {
  const parent = path.substring(0, path.lastIndexOf("/"));
  mkdirSync(parent, { recursive: true });
  writeFileSync(path, Buffer.alloc(sizeBytes));
}

describe("compressFile (via compressFiles)", () => {
  let logSpy: ReturnType<typeof spyOn>;
  let dir: string;

  beforeEach(() => {
    dir = tempDir();
    logSpy = spyOn(console, "log").mockImplementation(() => {});
    // Reset all mocks
    tinifyMock._source.convert.mockClear();
    tinifyMock._source.resize.mockClear();
    tinifyMock._source.toFile.mockClear();
    tinifyMock._source.store.mockClear();
    tinifyMock._source.result.mockClear();
    tinifyMock._result.extension.mockClear();
    tinifyMock.default.fromFile.mockClear();
  });

  afterEach(() => {
    logSpy.mockRestore();
    cleanDir(dir);
  });

  function makeFile(name: string, size: number): ResolvedFile {
    const filePath = join(dir, name);
    createFile(filePath, size);
    return { filePath, relativePath: name };
  }

  test("basic — calls fromFile and toFile, returns sizes", async () => {
    const file = makeFile("photo.png", 5000);
    // toFile mock writes a smaller file to simulate compression
    tinifyMock._source.toFile.mockImplementation(async (outPath: string) => {
      writeFileSync(outPath, Buffer.alloc(3000));
    });

    await compressFiles([file], {});
    expect(tinifyMock.default.fromFile).toHaveBeenCalledWith(file.filePath);
    expect(tinifyMock._source.toFile).toHaveBeenCalledWith(file.filePath);

    const output = JSON.parse(logSpy.mock.calls[0][0]);
    expect(output[0].originalSize).toBe(5000);
    expect(output[0].newSize).toBe(3000);
    expect(output[0].savings).toBeCloseTo(40, 0);
  });

  test("--convert calls source.convert with correct type", async () => {
    const file = makeFile("photo.png", 1000);
    tinifyMock._result.extension.mockImplementation(() => Promise.resolve("webp"));
    tinifyMock._source.toFile.mockImplementation(async (outPath: string) => {
      writeFileSync(outPath, Buffer.alloc(800));
    });

    await compressFiles([file], { convert: "webp" });
    expect(tinifyMock._source.convert).toHaveBeenCalledWith({ type: "image/webp" });
  });

  test("--convert=best uses */* type", async () => {
    const file = makeFile("photo.png", 1000);
    tinifyMock._result.extension.mockImplementation(() => Promise.resolve("webp"));
    tinifyMock._source.toFile.mockImplementation(async (outPath: string) => {
      writeFileSync(outPath, Buffer.alloc(800));
    });

    await compressFiles([file], { convert: "best" });
    expect(tinifyMock._source.convert).toHaveBeenCalledWith({ type: "*/*" });
  });

  test("--output (local) — writes to output dir", async () => {
    const file = makeFile("photo.png", 1000);
    const outDir = join(dir, "output");
    tinifyMock._source.toFile.mockImplementation(async (outPath: string) => {
      mkdirSync(outPath.substring(0, outPath.lastIndexOf("/")), { recursive: true });
      writeFileSync(outPath, Buffer.alloc(800));
    });

    await compressFiles([file], { output: outDir });
    expect(tinifyMock._source.toFile).toHaveBeenCalledWith(join(outDir, "photo.png"));
  });

  test("--output + --convert — output/name.newext", async () => {
    const file = makeFile("photo.png", 1000);
    const outDir = join(dir, "output");
    tinifyMock._result.extension.mockImplementation(() => Promise.resolve("avif"));
    tinifyMock._source.toFile.mockImplementation(async (outPath: string) => {
      mkdirSync(outPath.substring(0, outPath.lastIndexOf("/")), { recursive: true });
      writeFileSync(outPath, Buffer.alloc(800));
    });

    await compressFiles([file], { output: outDir, convert: "avif" });
    expect(tinifyMock._source.toFile).toHaveBeenCalledWith(join(outDir, "photo.avif"));
  });

  test("--resize calls source.resize", async () => {
    const file = makeFile("photo.png", 1000);
    tinifyMock._source.toFile.mockImplementation(async (outPath: string) => {
      writeFileSync(outPath, Buffer.alloc(500));
    });

    const resize = { method: "fit" as const, width: 800, height: 600 };
    await compressFiles([file], { resize });
    expect(tinifyMock._source.resize).toHaveBeenCalledWith(resize);

    const output = JSON.parse(logSpy.mock.calls[0][0]);
    expect(output[0].width).toBe(800);
    expect(output[0].height).toBe(600);
  });

  test("--resize + --convert chains both", async () => {
    const file = makeFile("photo.png", 1000);
    tinifyMock._result.extension.mockImplementation(() => Promise.resolve("webp"));
    tinifyMock._source.toFile.mockImplementation(async (outPath: string) => {
      writeFileSync(outPath, Buffer.alloc(500));
    });

    await compressFiles([file], {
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

    await compressFiles([file], { output: "s3://mybucket/images/" });

    expect(tinifyMock._source.store).toHaveBeenCalledWith(
      expect.objectContaining({
        service: "s3",
        aws_access_key_id: "AKID",
        aws_secret_access_key: "SECRET",
        region: "eu-west-1",
        path: "mybucket/images/photo.png",
      })
    );

    const output = JSON.parse(logSpy.mock.calls[0][0]);
    expect(output[0].newSize).toBeNull();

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

    await expect(compressFiles([file], { output: "s3://bucket/path/" })).rejects.toThrow(
      "AWS_ACCESS_KEY_ID"
    );

    process.env.AWS_ACCESS_KEY_ID = origKey;
    process.env.AWS_SECRET_ACCESS_KEY = origSecret;
  });

  test("savings edge case — 0 originalSize → 0%", async () => {
    const file = makeFile("photo.png", 0);
    tinifyMock._source.toFile.mockImplementation(async (outPath: string) => {
      writeFileSync(outPath, Buffer.alloc(0));
    });

    await compressFiles([file], {});
    const output = JSON.parse(logSpy.mock.calls[0][0]);
    expect(output[0].savings).toBe(0);
  });
});

describe("compressFiles output", () => {
  let logSpy: ReturnType<typeof spyOn>;
  let dir: string;

  beforeEach(() => {
    dir = tempDir();
    logSpy = spyOn(console, "log").mockImplementation(() => {});
    tinifyMock._source.convert.mockClear();
    tinifyMock._source.resize.mockClear();
    tinifyMock._source.toFile.mockClear();
    tinifyMock._source.store.mockClear();
    tinifyMock._source.result.mockClear();
    tinifyMock._result.extension.mockClear();
    tinifyMock.default.fromFile.mockClear();
    // Default toFile mock: write a slightly smaller file
    tinifyMock._source.toFile.mockImplementation(async (outPath: string) => {
      writeFileSync(outPath, Buffer.alloc(1500));
    });
  });

  afterEach(() => {
    logSpy.mockRestore();
    cleanDir(dir);
  });

  function makeFile(name: string, size: number): ResolvedFile {
    const filePath = join(dir, name);
    createFile(filePath, size);
    return { filePath, relativePath: name };
  }

  test("JSON output — console.log with JSON array", async () => {
    const file = makeFile("photo.png", 2000);

    await compressFiles([file], {});
    const parsed = JSON.parse(logSpy.mock.calls[0][0]);
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed[0].input).toBe(file.filePath);
  });

  test("pretty output — compressed summary", async () => {
    const file = makeFile("photo.png", 2000);

    await compressFiles([file], { pretty: true });
    const allOutput = logSpy.mock.calls.map((c: any) => c[0]).join("\n");
    expect(allOutput).toContain("photo.png");
    expect(allOutput).toContain("1 image compressed");
  });

  test("pretty output — converted summary", async () => {
    const file = makeFile("photo.png", 1000);
    tinifyMock._result.extension.mockImplementation(() => Promise.resolve("webp"));

    await compressFiles([file], { pretty: true, convert: "webp" });
    const allOutput = logSpy.mock.calls.map((c: any) => c[0]).join("\n");
    expect(allOutput).toContain("converted");
  });

  test("pretty output — resized summary", async () => {
    const file = makeFile("photo.png", 1000);

    await compressFiles([file], {
      pretty: true,
      resize: { method: "fit" as const, width: 800, height: 600 },
    });
    const allOutput = logSpy.mock.calls.map((c: any) => c[0]).join("\n");
    expect(allOutput).toContain("resized");
  });

  test("pretty output — resized and converted summary", async () => {
    const file = makeFile("photo.png", 1000);
    tinifyMock._result.extension.mockImplementation(() => Promise.resolve("webp"));

    await compressFiles([file], {
      pretty: true,
      convert: "webp",
      resize: { method: "fit" as const, width: 800 },
    });
    const allOutput = logSpy.mock.calls.map((c: any) => c[0]).join("\n");
    expect(allOutput).toContain("resized and converted");
  });

  test("pretty output — uploaded summary for S3", async () => {
    const file = makeFile("photo.png", 1000);
    const origKey = process.env.AWS_ACCESS_KEY_ID;
    const origSecret = process.env.AWS_SECRET_ACCESS_KEY;
    process.env.AWS_ACCESS_KEY_ID = "AKID";
    process.env.AWS_SECRET_ACCESS_KEY = "SECRET";

    await compressFiles([file], { pretty: true, output: "s3://bucket/path/" });
    const allOutput = logSpy.mock.calls.map((c: any) => c[0]).join("\n");
    expect(allOutput).toContain("uploaded");

    process.env.AWS_ACCESS_KEY_ID = origKey;
    process.env.AWS_SECRET_ACCESS_KEY = origSecret;
  });

  test("batching — processes in groups of 5", async () => {
    const files: ResolvedFile[] = Array.from({ length: 12 }, (_, i) => {
      return makeFile(`photo${i}.png`, 100);
    });

    await compressFiles(files, {});
    expect(tinifyMock.default.fromFile).toHaveBeenCalledTimes(12);

    const output = JSON.parse(logSpy.mock.calls[0][0]);
    expect(output).toHaveLength(12);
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
