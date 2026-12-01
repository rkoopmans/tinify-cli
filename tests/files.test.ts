import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, symlinkSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { dirname, join, sep } from "node:path";

import { CliError } from "../src/errors";
import { displayPath, realPath, resolveFiles } from "../src/files";
import { cleanDir, IS_ROOT, IS_WINDOWS, tempDir, touchFile } from "./helpers";

/**
 * Runs `fn` with `folder` as the current folder, passing that folder as process.cwd()
 * reports it: its real path, which on macOS isn't `folder` (temp folders are under the
 * /var symlink).
 */
async function inFolder<T>(folder: string, fn: (cwd: string) => Promise<T>): Promise<T> {
  const before = process.cwd();
  process.chdir(folder);
  try {
    return await fn(process.cwd());
  } finally {
    process.chdir(before);
  }
}

describe("displayPath", () => {
  test("below the current folder → from it", () => {
    expect(displayPath(join(process.cwd(), "site1", "a.png"))).toBe(join("site1", "a.png"));
  });

  test("outside the current folder → in full", () => {
    const outside = join(dirname(process.cwd()), "elsewhere", "a.png");
    expect(displayPath(outside)).toBe(outside);
  });

  test("the current folder itself → .", () => {
    expect(displayPath(process.cwd())).toBe(".");
  });
});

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
    expect((await resolveFiles([f], warn)).files).toEqual([
      { filePath: f, relativePath: "image.png" },
    ]);
  });

  test("every supported extension, case-insensitively", async () => {
    const names = ["a.png", "b.jpg", "c.jpeg", "d.webp", "e.avif", "f.jxl", "g.PNG", "h.JPG"];
    const { files } = await resolveFiles(
      names.map((n) => touchFile(dir, n)),
      warn,
    );
    expect(files).toHaveLength(names.length);
  });

  test("unsupported files are warned about and skipped", async () => {
    const good = touchFile(dir, "ok.png");
    const { files } = await resolveFiles([touchFile(dir, "anim.gif"), good], warn);
    expect(files.map((f) => f.filePath)).toEqual([good]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("unsupported format"));
  });

  test("a missing path is a failure, not a warning", async () => {
    const good = touchFile(dir, "ok.png");
    const gone = join(dir, "nope.png");
    const { files, failures } = await resolveFiles([gone, good], warn);
    expect(files.map((f) => f.filePath)).toEqual([good]);
    expect(failures).toEqual([{ path: gone, message: "not found" }]);
    expect(warn).not.toHaveBeenCalled();
  });

  test("a missing path named from the current folder fails under its full path", async () => {
    const good = touchFile(dir, "ok.png");
    await inFolder(dir, async (cwd) => {
      const { failures } = await resolveFiles(["nope.png", good], warn);
      expect(failures).toEqual([{ path: join(cwd, "nope.png"), message: "not found" }]);
    });
  });

  describe.skipIf(IS_WINDOWS || IS_ROOT)("folders that can't be read", () => {
    test("an unreadable subfolder is a failure under its full path; the rest is found", async () => {
      const photos = join(dir, "photos");
      touchFile(dir, "photos/a.png");
      touchFile(dir, "photos/private folder/b.png");
      chmodSync(join(photos, "private folder"), 0o000);
      try {
        await inFolder(dir, async (cwd) => {
          const { files, failures } = await resolveFiles(["photos"], warn);
          expect(files.map((f) => f.relativePath)).toEqual(["a.png"]);
          expect(failures).toEqual([
            {
              path: join(cwd, "photos", "private folder"),
              message: "can't read this folder (EACCES)",
            },
          ]);
        });
      } finally {
        chmodSync(join(photos, "private folder"), 0o755);
      }
    });

    test("a named folder that can't be read is a failure under its name", async () => {
      const priv = join(dir, "private");
      touchFile(dir, "private/b.png");
      touchFile(dir, "a.png");
      chmodSync(priv, 0o000);
      try {
        const { failures } = await resolveFiles([priv, join(dir, "a.png")], warn);
        expect(failures).toEqual([{ path: priv, message: "can't read this folder (EACCES)" }]);
      } finally {
        chmodSync(priv, 0o755);
      }
    });

    test("a path named inside a folder that can't be read: can't read it", async () => {
      const inside = join(dir, "private", "b.png");
      touchFile(dir, "private/b.png");
      touchFile(dir, "a.png");
      chmodSync(join(dir, "private"), 0o000);
      try {
        const { failures } = await resolveFiles([inside, join(dir, "a.png")], warn);
        expect(failures).toEqual([{ path: inside, message: "can't read it (EACCES)" }]);
      } finally {
        chmodSync(join(dir, "private"), 0o755);
      }
    });
  });

  test("a broken symlink inside a folder is a warning", async () => {
    touchFile(dir, "photos/a.png");
    const link = join(dir, "photos", "link.png");
    symlinkSync("gone.png", link, "file");
    const { files, failures } = await resolveFiles([join(dir, "photos")], warn);
    expect(files.map((f) => f.relativePath)).toEqual(["a.png"]);
    expect(failures).toEqual([]);
    expect(warn).toHaveBeenCalledWith(`tinify: not found: ${link}`);
  });

  test.skipIf(IS_WINDOWS)("a FIFO named directly is a warning", async () => {
    const fifo = join(dir, "pipe.png");
    Bun.spawnSync(["mkfifo", fifo]);
    const { failures } = await resolveFiles([fifo, touchFile(dir, "ok.png")], warn);
    expect(failures).toEqual([]);
    expect(warn).toHaveBeenCalledWith(`tinify: not a file or folder: ${fifo}`);
  });

  test("nothing left: each failure is warned about, then CliError", async () => {
    const gone = join(dir, "nope.png");
    await expect(resolveFiles([gone], warn)).rejects.toThrow("no valid image files found");
    expect(warn).toHaveBeenCalledWith(`tinify: ${gone}: not found`);
  });

  test("nothing left: the warning names a path from the current folder", async () => {
    await inFolder(dir, async () => {
      await expect(resolveFiles([join("sub", "nope.png")], warn)).rejects.toThrow(
        "no valid image files found",
      );
    });
    expect(warn).toHaveBeenCalledWith(`tinify: ${join("sub", "nope.png")}: not found`);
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

    const { files } = await resolveFiles([dir], warn);
    expect(files.map((f) => f.relativePath).toSorted()).toEqual(
      ["a.png", join("sub", "b.jpg"), join("sub", "deep", "c.webp")].toSorted(),
    );
    expect(warn).not.toHaveBeenCalled();
  });

  test("the same file named twice is listed once", async () => {
    const f = touchFile(dir, "a.png");
    expect((await resolveFiles([f, f, join(dir, ".", "a.png")], warn)).files).toHaveLength(1);
  });

  test("overlapping inputs list each file once, from the outermost folder", async () => {
    touchFile(dir, "top.png");
    const inner = touchFile(dir, "sub/inner.png");

    const { files } = await resolveFiles([dir, join(dir, "sub"), inner], warn);
    expect(files).toHaveLength(2);
    expect(files.find((f) => f.filePath === inner)?.relativePath).toBe(join("sub", "inner.png"));
  });

  test("a subfolder named before its folder: the folder's path wins, first position kept", async () => {
    const logo = touchFile(dir, "images/icons/logo.png");
    const top = touchFile(dir, "images/top.png");
    const { files } = await resolveFiles([join(dir, "images", "icons"), join(dir, "images")], warn);
    expect(files).toEqual([
      { filePath: logo, relativePath: join("icons", "logo.png") },
      { filePath: top, relativePath: "top.png" },
    ]);
  });

  test("a file named directly and reached through its folder takes the folder's path", async () => {
    const logo = touchFile(dir, "images/icons/logo.png");
    const { files } = await resolveFiles([logo, join(dir, "images")], warn);
    expect(files).toEqual([{ filePath: logo, relativePath: join("icons", "logo.png") }]);
  });

  test("a folder and a symlink to it list each image once, as first reached", async () => {
    const a = touchFile(dir, "photos/a.png");
    symlinkSync(join(dir, "photos"), join(dir, "photos-link"), "dir");

    const { files } = await resolveFiles([join(dir, "photos"), join(dir, "photos-link")], warn);
    expect(files).toEqual([{ filePath: a, relativePath: "a.png" }]);
  });

  test("an image and a symlink to it in one folder are listed once", async () => {
    const a = touchFile(dir, "photos/a.png");
    symlinkSync(a, join(dir, "photos", "b.png"), "file");

    expect((await resolveFiles([join(dir, "photos")], warn)).files).toHaveLength(1);
    expect((await resolveFiles([join(dir, "photos", "b.png"), a], warn)).files).toHaveLength(1);
  });

  describe("the --output folder inside an input folder", () => {
    test("is skipped", async () => {
      touchFile(dir, "photos/a.png");
      touchFile(dir, "photos/min/a.png");
      const verbose = mock((_message: string) => {});
      const { files } = await resolveFiles([join(dir, "photos")], warn, {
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
      const { files: viaLink } = await resolveFiles([join(dir, "photos")], warn, {
        outputDir: join(dir, "link"),
      });
      expect(viaLink.map((f) => f.relativePath)).toEqual(["a.png"]);
      const { files: viaDots } = await resolveFiles([join(dir, "photos")], warn, {
        outputDir: join(dir, "photos", "x", "..", "min"),
      });
      expect(viaDots.map((f) => f.relativePath)).toEqual(["a.png"]);
    });

    test("named as an input itself, it is skipped with a warning", async () => {
      const a = touchFile(dir, "photos/a.png");
      touchFile(dir, "photos/min/a.png");
      const min = join(dir, "photos", "min");
      const { files } = await resolveFiles([a, min], warn, { outputDir: min });
      expect(files.map((f) => f.filePath)).toEqual([a]);
      expect(warn).toHaveBeenCalledWith(`tinify: skipping ${min}: it's the --output folder`);
    });

    test("also when --output has a trailing separator", async () => {
      const a = touchFile(dir, "photos/a.png");
      touchFile(dir, "photos/min/a.png");
      const min = join(dir, "photos", "min");
      const { files } = await resolveFiles([a, min], warn, { outputDir: min + sep });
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
      expect((await resolveFiles([dir], warn)).files).toHaveLength(700_000);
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
      expect((await resolveFiles([join(dir, "photos")], warn)).files).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });
});
