import { describe, test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { parseArgs, parseResize } from "../src/index";
import { mockExit } from "./helpers";

describe("parseArgs", () => {
  let exitSpy: ReturnType<typeof mockExit>;
  let errorSpy: ReturnType<typeof spyOn>;
  let logSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    exitSpy = mockExit();
    errorSpy = spyOn(console, "error").mockImplementation(() => {});
    logSpy = spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    exitSpy.mockRestore();
    errorSpy.mockRestore();
    logSpy.mockRestore();
  });

  test("single positional arg", () => {
    const result = parseArgs(["bun", "tinify", "image.png"]);
    expect(result.positional).toEqual(["image.png"]);
  });

  test("multiple positional args", () => {
    const result = parseArgs(["bun", "tinify", "a.png", "b.jpg", "c.webp"]);
    expect(result.positional).toEqual(["a.png", "b.jpg", "c.webp"]);
  });

  test("no args", () => {
    const result = parseArgs(["bun", "tinify"]);
    expect(result.positional).toEqual([]);
  });

  test("--help sets help=true", () => {
    const result = parseArgs(["bun", "tinify", "--help"]);
    expect(result.help).toBe(true);
  });

  test("-h sets help=true", () => {
    const result = parseArgs(["bun", "tinify", "-h"]);
    expect(result.help).toBe(true);
  });

  test("--version sets version=true", () => {
    const result = parseArgs(["bun", "tinify", "--version"]);
    expect(result.version).toBe(true);
  });

  test("-V sets version=true", () => {
    const result = parseArgs(["bun", "tinify", "-V"]);
    expect(result.version).toBe(true);
  });

  test("--convert=webp", () => {
    const result = parseArgs(["bun", "tinify", "img.png", "--convert=webp"]);
    expect(result.convert).toBe("webp");
  });

  test("--convert=avif", () => {
    const result = parseArgs(["bun", "tinify", "img.png", "--convert=avif"]);
    expect(result.convert).toBe("avif");
  });

  test("--convert=best", () => {
    const result = parseArgs(["bun", "tinify", "img.png", "--convert=best"]);
    expect(result.convert).toBe("best");
  });

  test("--output= local dir", () => {
    const result = parseArgs(["bun", "tinify", "img.png", "--output=out/"]);
    expect(result.output).toBe("out/");
  });

  test("--output= s3 path", () => {
    const result = parseArgs(["bun", "tinify", "img.png", "--output=s3://bucket/path"]);
    expect(result.output).toBe("s3://bucket/path");
  });

  test("--json sets json=true, default false", () => {
    expect(parseArgs(["bun", "tinify", "img.png"]).json).toBe(false);
    expect(parseArgs(["bun", "tinify", "img.png", "--json"]).json).toBe(true);
  });

  test("--no-progress sets noProgress=true, default false", () => {
    expect(parseArgs(["bun", "tinify", "img.png"]).noProgress).toBe(false);
    expect(parseArgs(["bun", "tinify", "img.png", "--no-progress"]).noProgress).toBe(true);
  });

  test("--resize=800x600", () => {
    const result = parseArgs(["bun", "tinify", "img.png", "--resize=800x600"]);
    expect(result.resize).toBe("800x600");
  });

  test("--method=cover", () => {
    const result = parseArgs(["bun", "tinify", "img.png", "--method=cover"]);
    expect(result.method).toBe("cover");
  });

  test("config subcommand", () => {
    const result = parseArgs(["bun", "tinify", "config", "--key=abc123"]);
    expect(result.isConfig).toBe(true);
    expect(result.configKey).toBe("abc123");
  });

  test("register sets isRegister=true", () => {
    const result = parseArgs(["bun", "tinify", "register"]);
    expect(result.isRegister).toBe(true);
  });

  test("register with --email and --name", () => {
    const result = parseArgs(["bun", "tinify", "register", "--email=test@example.com", "--name=Test"]);
    expect(result.isRegister).toBe(true);
    expect(result.email).toBe("test@example.com");
    expect(result.name).toBe("Test");
  });

  test("--dry-run sets dryRun=true, default false", () => {
    expect(parseArgs(["bun", "tinify", "img.png"]).dryRun).toBe(false);
    expect(parseArgs(["bun", "tinify", "img.png", "--dry-run"]).dryRun).toBe(true);
  });

  test("--verbose sets verbose=true, default false", () => {
    expect(parseArgs(["bun", "tinify", "img.png"]).verbose).toBe(false);
    expect(parseArgs(["bun", "tinify", "img.png", "--verbose"]).verbose).toBe(true);
  });

  test("-v sets verbose=true", () => {
    expect(parseArgs(["bun", "tinify", "img.png", "-v"]).verbose).toBe(true);
  });

  test("unknown option exits with error", () => {
    expect(() => parseArgs(["bun", "tinify", "--unknown"])).toThrow("EXIT");
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("unknown option: --unknown"));
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  test("bare words are positional, not errors", () => {
    const result = parseArgs(["bun", "tinify", "myfile.png", "dir/"]);
    expect(result.positional).toEqual(["myfile.png", "dir/"]);
  });

  test("combined flags", () => {
    const result = parseArgs([
      "bun", "tinify", "a.png", "b.jpg",
      "--convert=webp", "--output=out/", "--json", "--no-progress",
      "--resize=800x600", "--method=fit",
    ]);
    expect(result.positional).toEqual(["a.png", "b.jpg"]);
    expect(result.convert).toBe("webp");
    expect(result.output).toBe("out/");
    expect(result.json).toBe(true);
    expect(result.noProgress).toBe(true);
    expect(result.resize).toBe("800x600");
    expect(result.method).toBe("fit");
  });
});

describe("parseResize", () => {
  let exitSpy: ReturnType<typeof mockExit>;
  let errorSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    exitSpy = mockExit();
    errorSpy = spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    exitSpy.mockRestore();
    errorSpy.mockRestore();
  });

  test("800x600 — width and height", () => {
    expect(parseResize("800x600")).toEqual({ width: 800, height: 600 });
  });

  test("800x — width only", () => {
    expect(parseResize("800x")).toEqual({ width: 800 });
  });

  test("x600 — height only", () => {
    expect(parseResize("x600")).toEqual({ height: 600 });
  });

  test("1x1 — small dimensions", () => {
    expect(parseResize("1x1")).toEqual({ width: 1, height: 1 });
  });

  test("x — invalid, exits", () => {
    expect(() => parseResize("x")).toThrow("EXIT");
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  test("800 — no x separator, exits", () => {
    expect(() => parseResize("800")).toThrow("EXIT");
  });

  test("axb — non-numeric, exits", () => {
    expect(() => parseResize("axb")).toThrow("EXIT");
  });

  test("empty string — exits", () => {
    expect(() => parseResize("")).toThrow("EXIT");
  });

  test("800x600x400 — too many parts, exits", () => {
    expect(() => parseResize("800x600x400")).toThrow("EXIT");
  });
});
