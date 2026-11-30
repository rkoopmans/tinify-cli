import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { join, sep } from "node:path";

import { CliError } from "../src/errors";
import { realPath, resolveFiles } from "../src/files";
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

  test("overlapping inputs list each file once, from the outermost folder", async () => {
    touchFile(dir, "top.png");
    const inner = touchFile(dir, "sub/inner.png");

    const files = await resolveFiles([dir, join(dir, "sub"), inner], warn);
    expect(files).toHaveLength(2);
    expect(files.find((f) => f.filePath === inner)?.relativePath).toBe(join("sub", "inner.png"));
  });

  test("a subfolder named before its folder: the folder's path wins, first position kept", async () => {
    const logo = touchFile(dir, "images/icons/logo.png");
    const top = touchFile(dir, "images/top.png");
    const files = await resolveFiles([join(dir, "images", "icons"), join(dir, "images")], warn);
    expect(files).toEqual([
      { filePath: logo, relativePath: join("icons", "logo.png") },
      { filePath: top, relativePath: "top.png" },
    ]);
  });

  test("a file named directly and reached through its folder takes the folder's path", async () => {
    const logo = touchFile(dir, "images/icons/logo.png");
    const files = await resolveFiles([logo, join(dir, "images")], warn);
    expect(files).toEqual([{ filePath: logo, relativePath: join("icons", "logo.png") }]);
  });

  test("a folder and a symlink to it list each image once, as first reached", async () => {
    const a = touchFile(dir, "photos/a.png");
    symlinkSync(join(dir, "photos"), join(dir, "photos-link"), "dir");

    const files = await resolveFiles([join(dir, "photos"), join(dir, "photos-link")], warn);
    expect(files).toEqual([{ filePath: a, relativePath: "a.png" }]);
  });

  test("an image and a symlink to it in one folder are listed once", async () => {
    const a = touchFile(dir, "photos/a.png");
    symlinkSync(a, join(dir, "photos", "b.png"), "file");

    expect(await resolveFiles([join(dir, "photos")], warn)).toHaveLength(1);
    expect(await resolveFiles([join(dir, "photos", "b.png"), a], warn)).toHaveLength(1);
  });

  describe("the --output folder inside an input folder", () => {
    test("is skipped", async () => {
      touchFile(dir, "photos/a.png");
      touchFile(dir, "photos/min/a.png");
      const verbose = mock((_message: string) => {});
      const files = await resolveFiles([join(dir, "photos")], warn, {
        outputDir: join(dir, "photos", "min"),
        verbose,
      });
      expect(files.map((f) => f.relativePath)).toEqual(["a.png"]);
      expect(verbose).toHaveBeenCalledTimes(1);
      expect(verbose).toHaveBeenCalledWith(
        `skipping ${join(dir, "photos", "min")}: it's the --output folder`,
      );
    });

    test("also when --output names it through a symlink or a relative path", async () => {
      touchFile(dir, "photos/a.png");
      touchFile(dir, "photos/min/a.png");
      symlinkSync(join(dir, "photos", "min"), join(dir, "link"), "dir");
      const viaLink = await resolveFiles([join(dir, "photos")], warn, {
        outputDir: join(dir, "link"),
      });
      expect(viaLink.map((f) => f.relativePath)).toEqual(["a.png"]);
      const viaDots = await resolveFiles([join(dir, "photos")], warn, {
        outputDir: join(dir, "photos", "x", "..", "min"),
      });
      expect(viaDots.map((f) => f.relativePath)).toEqual(["a.png"]);
    });

    test("named as an input itself, it is skipped with a warning", async () => {
      const a = touchFile(dir, "photos/a.png");
      touchFile(dir, "photos/min/a.png");
      const min = join(dir, "photos", "min");
      const files = await resolveFiles([a, min], warn, { outputDir: min });
      expect(files.map((f) => f.filePath)).toEqual([a]);
      expect(warn).toHaveBeenCalledWith(`tinify: skipping ${min}: it's the --output folder`);
    });

    test("also when --output has a trailing separator", async () => {
      const a = touchFile(dir, "photos/a.png");
      touchFile(dir, "photos/min/a.png");
      const min = join(dir, "photos", "min");
      const files = await resolveFiles([a, min], warn, { outputDir: min + sep });
      expect(files.map((f) => f.filePath)).toEqual([a]);
    });

    test("the --output folder as the only input leaves nothing to compress", async () => {
      const min = join(dir, "photos", "min");
      touchFile(dir, "photos/min/a.png");
      await expect(resolveFiles([min], warn, { outputDir: min })).rejects.toThrow(
        "no valid image files found",
      );
      expect(warn).toHaveBeenCalledWith(`tinify: skipping ${min}: it's the --output folder`);
    });
  });

  test("a folder with 700,000 images is walked", async () => {
    mkdirSync(join(dir, "big"));
    const bigDir = join(dir, "big");
    const fakeEntries = Array.from({ length: 700_000 }, (_, i) => ({
      name: `${i}.png`,
      isDirectory: () => false,
      isFile: () => true,
      isSymbolicLink: () => false,
    }));
    const realReaddir = fsp.readdir as (...args: unknown[]) => Promise<unknown>;
    const spy = spyOn(fsp, "readdir").mockImplementation(((path: unknown, ...rest: unknown[]) =>
      path === bigDir ? Promise.resolve(fakeEntries) : realReaddir(path, ...rest)) as never);
    try {
      expect(await resolveFiles([dir], warn)).toHaveLength(700_000);
    } finally {
      spy.mockRestore();
    }
  }, 20_000);
});

const eisdir = () =>
  spyOn(fsp, "realpath").mockImplementation((async () => {
    throw Object.assign(new Error("EISDIR: illegal operation on a directory, realpath"), {
      code: "EISDIR",
    });
  }) as never);

describe("realPath", () => {
  let dir: string;
  let warn: ReturnType<typeof mock<(message: string) => void>>;

  beforeEach(() => {
    dir = tempDir();
    warn = mock(() => {});
  });

  afterEach(() => cleanDir(dir));

  test("EISDIR (some Windows virtual drives) falls back to the resolved path", async () => {
    const spy = eisdir();
    try {
      expect(await realPath(join(dir, "x", "..", "a.png"))).toBe(join(dir, "a.png"));
    } finally {
      spy.mockRestore();
    }
  });

  test.each(["ENAMETOOLONG", "ENOENT", "EACCES"])("%s is thrown as it is", async (code) => {
    const spy = spyOn(fsp, "realpath").mockImplementation((async () => {
      throw Object.assign(new Error(code), { code });
    }) as never);
    try {
      await expect(realPath(join(dir, "a.png"))).rejects.toMatchObject({ code });
    } finally {
      spy.mockRestore();
    }
  });

  test("resolveFiles works where every realpath fails with EISDIR", async () => {
    touchFile(dir, "photos/a.png");
    const spy = eisdir();
    try {
      expect(await resolveFiles([join(dir, "photos")], warn)).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });
});
