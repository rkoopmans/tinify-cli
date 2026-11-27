import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { CliError } from "../src/errors";
import { resolveFiles } from "../src/files";
import { cleanDir, tempDir, touchFile } from "./helpers";

describe("resolveFiles", () => {
  let dir: string;
  let warn: ReturnType<typeof mock<(message: string) => void>>;

  beforeEach(() => {
    dir = tempDir();
    warn = mock(() => {});
  });

  afterEach(() => cleanDir(dir));

  test("single file → absolute filePath, basename as relativePath", async () => {
    const f = touchFile(dir, "image.png");
    expect(await resolveFiles([f], warn)).toEqual([{ filePath: f, relativePath: "image.png" }]);
  });

  test("every supported extension, case-insensitively", async () => {
    const names = ["a.png", "b.jpg", "c.jpeg", "d.webp", "e.avif", "f.jxl", "g.PNG", "h.JPG"];
    const files = await resolveFiles(
      names.map((n) => touchFile(dir, n)),
      warn,
    );
    expect(files).toHaveLength(names.length);
  });

  test("unsupported files are warned about and skipped", async () => {
    const good = touchFile(dir, "ok.png");
    const files = await resolveFiles([touchFile(dir, "anim.gif"), good], warn);
    expect(files.map((f) => f.filePath)).toEqual([good]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("unsupported format"));
  });

  test("missing files are warned about and skipped", async () => {
    const good = touchFile(dir, "ok.png");
    await resolveFiles([join(dir, "nope.png"), good], warn);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("not found"));
  });

  test("no usable files → CliError", async () => {
    await expect(resolveFiles([touchFile(dir, "nope.txt")], warn)).rejects.toThrow(
      new CliError("no valid image files found"),
    );
  });

  test("directory → images found recursively, other files ignored without warnings", async () => {
    touchFile(dir, "a.png");
    touchFile(dir, "sub/b.jpg");
    touchFile(dir, "sub/deep/c.webp");
    touchFile(dir, "readme.txt");
    mkdirSync(join(dir, "empty"));

    const files = await resolveFiles([dir], warn);
    expect(files.map((f) => f.relativePath).toSorted()).toEqual(
      ["a.png", join("sub", "b.jpg"), join("sub", "deep", "c.webp")].toSorted(),
    );
    expect(warn).not.toHaveBeenCalled();
  });

  test("the same file named twice is listed once", async () => {
    const f = touchFile(dir, "a.png");
    expect(await resolveFiles([f, f, join(dir, ".", "a.png")], warn)).toHaveLength(1);
  });

  test("overlapping inputs list each file once, as first reached", async () => {
    touchFile(dir, "top.png");
    const inner = touchFile(dir, "sub/inner.png");

    const files = await resolveFiles([dir, join(dir, "sub"), inner], warn);
    expect(files).toHaveLength(2);
    expect(files.find((f) => f.filePath === inner)?.relativePath).toBe(join("sub", "inner.png"));
  });
});
