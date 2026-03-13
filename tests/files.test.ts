import { describe, test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { resolveFiles } from "../src/files";
import { mockExit, tempDir, cleanDir, touchFile } from "./helpers";
import { join } from "path";
import { mkdirSync } from "fs";

describe("resolveFiles", () => {
  let dir: string;
  let exitSpy: ReturnType<typeof mockExit>;
  let errorSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    dir = tempDir();
    exitSpy = mockExit();
    errorSpy = spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanDir(dir);
    exitSpy.mockRestore();
    errorSpy.mockRestore();
  });

  test("single .png file", async () => {
    const f = touchFile(dir, "image.png");
    const files = await resolveFiles([f]);
    expect(files).toHaveLength(1);
    expect(files[0]!.filePath).toBe(f);
    expect(files[0]!.relativePath).toBe("image.png");
  });

  test("supported extensions — .jpg, .jpeg, .webp, .avif", async () => {
    const exts = [".jpg", ".jpeg", ".webp", ".avif"];
    const paths = exts.map((ext) => touchFile(dir, `img${ext}`));
    const files = await resolveFiles(paths);
    expect(files).toHaveLength(4);
  });

  test("filePath is absolute", async () => {
    const f = touchFile(dir, "abs.png");
    const files = await resolveFiles([f]);
    expect(files[0]!.filePath.startsWith("/")).toBe(true);
  });

  test("unsupported extensions — .gif, .bmp, no ext", async () => {
    const gif = touchFile(dir, "anim.gif");
    const bmp = touchFile(dir, "old.bmp");
    const noext = touchFile(dir, "noext");

    expect(() => resolveFiles([gif, bmp, noext])).toThrow("EXIT");
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("unsupported format"));
  });

  test("not found — logs error, skips", async () => {
    const missing = join(dir, "nope.png");
    expect(() => resolveFiles([missing])).toThrow("EXIT");
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("not found"));
  });

  test("case insensitive — .PNG, .JPG work", async () => {
    const f1 = touchFile(dir, "upper.PNG");
    const f2 = touchFile(dir, "upper.JPG");
    const files = await resolveFiles([f1, f2]);
    expect(files).toHaveLength(2);
  });

  test("directory — finds all images recursively", async () => {
    touchFile(dir, "a.png");
    touchFile(dir, "sub/b.jpg");
    touchFile(dir, "sub/deep/c.webp");
    touchFile(dir, "readme.txt"); // should be ignored

    const files = await resolveFiles([dir]);
    expect(files).toHaveLength(3);
  });

  test("directory — relativePath preserves subdirectory structure", async () => {
    touchFile(dir, "sub/image.png");
    const files = await resolveFiles([dir]);
    expect(files[0]!.relativePath).toBe(join("sub", "image.png"));
  });

  test("directory — ignores non-image files silently", async () => {
    touchFile(dir, "data.json");
    touchFile(dir, "script.sh");
    touchFile(dir, "real.png");

    const files = await resolveFiles([dir]);
    expect(files).toHaveLength(1);
    // errorSpy should NOT have been called for .json/.sh in directory walk
    expect(errorSpy).not.toHaveBeenCalled();
  });

  test("directory — handles empty subdirectories", async () => {
    mkdirSync(join(dir, "empty"), { recursive: true });
    touchFile(dir, "ok.png");

    const files = await resolveFiles([dir]);
    expect(files).toHaveLength(1);
  });

  test("mixed inputs — files + directories", async () => {
    const single = touchFile(dir, "standalone.png");
    const subdir = join(dir, "subdir");
    mkdirSync(subdir, { recursive: true });
    touchFile(dir, "subdir/inner.jpg");

    const files = await resolveFiles([single, subdir]);
    expect(files).toHaveLength(2);
  });

  test("no valid files — process.exit(1)", async () => {
    const txt = touchFile(dir, "nope.txt");
    expect(() => resolveFiles([txt])).toThrow("EXIT");
    expect(errorSpy).toHaveBeenCalledWith("tinify: no valid image files found");
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});
