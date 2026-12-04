import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { join } from "node:path";

import { FolderNotWritableError, OutputExistsError, PartialWriteError } from "../src/errors";
import {
  checkFolderWritable,
  openInPlace,
  writeAll,
  writeFileAtomic,
  writeInPlace,
  writeNew,
  writeNewWhole,
} from "../src/write-file";
import { cleanDir, IS_ROOT, IS_WINDOWS, tempDir } from "./helpers";

const mode = (path: string) => statSync(path).mode & 0o777;

/**
 * Spies on open and rename, recording the order of sync, close and rename calls, and
 * when sync finished ("synced"): a close or rename that doesn't wait for the sync comes
 * before it.
 */
function recordCalls(): { calls: string[]; restore: () => void } {
  const calls: string[] = [];
  const realOpen = fsp.open;
  const open = spyOn(fsp, "open").mockImplementation((async (
    ...args: Parameters<typeof realOpen>
  ) => {
    const handle = await realOpen(...args);
    const sync = handle.sync.bind(handle);
    const close = handle.close.bind(handle);
    handle.sync = async () => {
      calls.push("sync");
      await sync();
      calls.push("synced");
    };
    handle.close = async () => {
      calls.push("close");
      await close();
    };
    return handle;
  }) as unknown as typeof fsp.open);
  const realRename = fsp.rename;
  const rename = spyOn(fsp, "rename").mockImplementation(async (from, to) => {
    calls.push("rename");
    await realRename(from, to);
  });
  return {
    calls,
    restore: () => {
      open.mockRestore();
      rename.mockRestore();
    },
  };
}

/** Makes open resolve a fake handle whose writeFile rejects with `code`. */
function failingHandle(code: string, message: string) {
  const handle = {
    writeFile: () => Promise.reject(Object.assign(new Error(message), { code })),
    truncate: () => Promise.resolve(),
    sync: () => Promise.resolve(),
    close: mock(() => Promise.resolve()),
  };
  const open = spyOn(fsp, "open").mockResolvedValue(handle as unknown as fsp.FileHandle);
  return { handle, open };
}

describe("writeFileAtomic", () => {
  let dir: string;
  beforeEach(() => {
    dir = tempDir();
  });
  afterEach(() => cleanDir(dir));

  test("creates the file and missing parent folders", async () => {
    const path = join(dir, "a/b/out.bin");
    await writeFileAtomic(path, "hello");
    expect(readFileSync(path, "utf-8")).toBe("hello");
  });

  // Windows has no mode bits beyond read-only; the e2e tests cover it there.
  test.skipIf(IS_WINDOWS)("replaces an existing file, keeping its permissions", async () => {
    const path = join(dir, "img.png");
    writeFileSync(path, "old");
    chmodSync(path, 0o640);
    await writeFileAtomic(path, "new");
    expect(readFileSync(path, "utf-8")).toBe("new");
    expect(mode(path)).toBe(0o640);
  });

  test.skipIf(IS_WINDOWS)("an explicit mode wins over the existing permissions", async () => {
    const path = join(dir, "secret.json");
    writeFileSync(path, "old");
    chmodSync(path, 0o644);
    await writeFileAtomic(path, "new", { mode: 0o600 });
    expect(mode(path)).toBe(0o600);
  });

  test("writes through a symlink instead of replacing it", async () => {
    const target = join(dir, "real.png");
    const link = join(dir, "link.png");
    writeFileSync(target, "old");
    symlinkSync(target, link, "file");
    await writeFileAtomic(link, "new");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf-8")).toBe("new");
  });

  // Windows ignores the read-only flag on folders; the e2e tests deny writes with an ACL there.
  test.skipIf(IS_ROOT || IS_WINDOWS)(
    "a folder that won't take the temp file is refused, and the file left unchanged",
    async () => {
      const sub = join(dir, "locked");
      const path = join(sub, "img.png");
      mkdirSync(sub);
      writeFileSync(path, "old");
      chmodSync(sub, 0o555);
      try {
        const err = await writeFileAtomic(path, "new").catch((e) => e);
        expect(err).toBeInstanceOf(FolderNotWritableError);
        expect(err.message).toBe(`the folder ${realpathSync(sub)} is not writable (EACCES)`);
        expect(readFileSync(path, "utf-8")).toBe("old");
      } finally {
        chmodSync(sub, 0o755);
      }
    },
  );

  test.skipIf(IS_ROOT)(
    "a write-protected file is refused and left unchanged, as a plain write would",
    async () => {
      const path = join(dir, "img.png");
      writeFileSync(path, "old");
      chmodSync(path, 0o444);

      const err = await writeFileAtomic(path, "new").catch((e) => e);

      // Windows refuses a read-only file with EPERM.
      expect(err.code).toBe(IS_WINDOWS ? "EPERM" : "EACCES");
      expect(readFileSync(path, "utf-8")).toBe("old");
      expect(mode(path)).toBe(0o444);
      expect(readdirSync(dir)).toEqual(["img.png"]);
    },
  );

  test("a failed write leaves no temp file behind", async () => {
    const path = join(dir, "taken");
    mkdirSync(join(path, "child"), { recursive: true }); // a directory can't be replaced by a file
    await expect(writeFileAtomic(path, "data")).rejects.toThrow();
    expect(readdirSync(dir)).toEqual(["taken"]);
  });
});

describe("writeInPlace", () => {
  let dir: string;
  beforeEach(() => {
    dir = tempDir();
  });
  afterEach(() => cleanDir(dir));

  test("writes into the same file: the inode is kept and a hard link sees the new bytes", async () => {
    const a = join(dir, "a.png");
    const b = join(dir, "b.png");
    writeFileSync(a, "old-old-old");
    linkSync(a, b);
    const inoBefore = statSync(a).ino;

    await writeInPlace(a, Buffer.from("new"));

    expect(readFileSync(a, "utf-8")).toBe("new");
    expect(readFileSync(b, "utf-8")).toBe("new");
    expect(statSync(a).ino).toBe(inoBefore);
  });

  test("a result larger than the original grows the file", async () => {
    const a = join(dir, "a.png");
    writeFileSync(a, "old");
    await writeInPlace(a, Buffer.from("much longer result"));
    expect(readFileSync(a, "utf-8")).toBe("much longer result");
  });

  test("through a symlink: the target gets the bytes, the link stays", async () => {
    const target = join(dir, "real.png");
    const link = join(dir, "link.png");
    writeFileSync(target, "old");
    symlinkSync(target, link, "file");
    await writeInPlace(link, Buffer.from("new"));
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf-8")).toBe("new");
  });

  // Windows has no mode bits beyond read-only.
  test.skipIf(IS_WINDOWS)("keeps the permissions", async () => {
    const a = join(dir, "a.png");
    writeFileSync(a, "old");
    chmodSync(a, 0o640);
    await writeInPlace(a, Buffer.from("new"));
    expect(mode(a)).toBe(0o640);
  });

  test.skipIf(IS_ROOT)(
    "a write-protected file is refused (EACCES, or EPERM on Windows) and left unchanged",
    async () => {
      const a = join(dir, "a.png");
      writeFileSync(a, "old");
      chmodSync(a, 0o444);
      const err = await writeInPlace(a, Buffer.from("new")).catch((e) => e);
      expect(err.code).toBe(IS_WINDOWS ? "EPERM" : "EACCES");
      expect(err).not.toBeInstanceOf(PartialWriteError);
      expect(readFileSync(a, "utf-8")).toBe("old");
    },
  );

  test("syncs before closing", async () => {
    const a = join(dir, "a.png");
    writeFileSync(a, "old");
    const { calls, restore } = recordCalls();
    try {
      await writeInPlace(a, Buffer.from("new"));
    } finally {
      restore();
    }
    expect(calls).toEqual(["sync", "synced", "close"]);
  });

  test("a failure after opening is a PartialWriteError with the errno code", async () => {
    const a = join(dir, "a.png");
    writeFileSync(a, "old");
    const { handle, open } = failingHandle("EIO", "EIO: i/o error");
    try {
      const err = await writeInPlace(a, Buffer.from("x")).catch((e) => e);
      expect(err).toBeInstanceOf(PartialWriteError);
      expect(err.code).toBe("EIO");
      expect(err.message).toBe(
        "the write failed partway, so the image may be damaged (EIO: i/o error)",
      );
      expect(handle.close).toHaveBeenCalled();
    } finally {
      open.mockRestore();
    }
  });

  test("a close that fails while the write failed doesn't replace the write's error", async () => {
    const a = join(dir, "a.png");
    writeFileSync(a, "old");
    const { handle, open } = failingHandle("ENOSPC", "ENOSPC: no space left");
    handle.close.mockImplementation(() => Promise.reject(new Error("close failed")));
    try {
      const err = await writeInPlace(a, Buffer.from("x")).catch((e) => e);
      expect(err).toBeInstanceOf(PartialWriteError);
      expect(err.code).toBe("ENOSPC");
    } finally {
      open.mockRestore();
    }
  });
});

describe("openInPlace", () => {
  let dir: string;
  beforeEach(() => {
    dir = tempDir();
  });
  afterEach(() => cleanDir(dir));

  test("reads the file, then replaces it in the same inode, shorter or longer", async () => {
    const a = join(dir, "a.png");
    const b = join(dir, "b.png");
    writeFileSync(a, "old-old-old");
    linkSync(a, b);
    const inoBefore = statSync(a).ino;
    const file = await openInPlace(a);
    try {
      expect((await file.read()).toString()).toBe("old-old-old");
      await file.replace(Buffer.from("new"));
    } finally {
      await file.close();
    }
    expect(readFileSync(a, "utf-8")).toBe("new");
    expect(readFileSync(b, "utf-8")).toBe("new");
    expect(statSync(a).ino).toBe(inoBefore);
    const again = await openInPlace(a);
    await again.replace(Buffer.from("much longer result"));
    await again.close();
    expect(readFileSync(a, "utf-8")).toBe("much longer result");
  });

  test.skipIf(IS_WINDOWS)(
    "writes to the file opened, wherever its path leads by then",
    async () => {
      const a = join(dir, "a.png");
      const other = join(dir, "other.png");
      writeFileSync(a, "old");
      writeFileSync(other, "theirs");
      const file = await openInPlace(a);
      fs.renameSync(a, join(dir, "moved.png"));
      symlinkSync(other, a);
      await file.replace(Buffer.from("new"));
      await file.close();
      expect(readFileSync(join(dir, "moved.png"), "utf-8")).toBe("new");
      expect(readFileSync(other, "utf-8")).toBe("theirs");
    },
  );

  test.skipIf(IS_WINDOWS)("a symlink is refused (ELOOP), its target untouched", async () => {
    const target = join(dir, "real.png");
    const link = join(dir, "link.png");
    writeFileSync(target, "old");
    symlinkSync(target, link, "file");
    await expect(openInPlace(link)).rejects.toMatchObject({ code: "ELOOP" });
    expect(readFileSync(target, "utf-8")).toBe("old");
  });

  test("a failed write is a PartialWriteError with the errno code", async () => {
    const a = join(dir, "a.png");
    writeFileSync(a, "old");
    const file = await openInPlace(a);
    // A handle closed under it: the write fails after the open.
    await file.close();
    const err = await file.replace(Buffer.from("x")).catch((e) => e);
    expect(err).toBeInstanceOf(PartialWriteError);
    expect(err.message).toStartWith("the write failed partway, so the image may be damaged (");
    expect(readFileSync(a, "utf-8")).toBe("old");
  });
});

describe("writeNew", () => {
  test.skipIf(IS_WINDOWS)("creates the file with the given mode", async () => {
    const path = join(dir, "new.png");
    await writeNew(path, new Uint8Array(3), 0o600);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  let dir: string;
  beforeEach(() => {
    dir = tempDir();
  });
  afterEach(() => cleanDir(dir));

  test("creates the file and syncs it before closing", async () => {
    const p = join(dir, "out.png");
    const { calls, restore } = recordCalls();
    try {
      await writeNew(p, Buffer.from("fresh"));
    } finally {
      restore();
    }
    expect(readFileSync(p, "utf-8")).toBe("fresh");
    expect(calls).toEqual(["sync", "synced", "close"]);
  });

  test("a file that appeared meanwhile is an OutputExistsError, and is kept", async () => {
    const p = join(dir, "out.png");
    writeFileSync(p, "keep me");
    await expect(writeNew(p, Buffer.from("x"))).rejects.toThrow(
      `${p} already exists; refusing to overwrite it`,
    );
    expect(readFileSync(p, "utf-8")).toBe("keep me");
  });

  test("a failed write removes the partial file", async () => {
    const p = join(dir, "out.png");
    const realOpen = fsp.open;
    const open = spyOn(fsp, "open").mockImplementation((async (
      ...args: Parameters<typeof realOpen>
    ) => {
      const handle = await realOpen(...args);
      handle.writeFile = () =>
        Promise.reject(Object.assign(new Error("ENOSPC: no space left"), { code: "ENOSPC" }));
      return handle;
    }) as unknown as typeof fsp.open);
    try {
      const err = await writeNew(p, Buffer.from("x")).catch((e) => e);
      expect(err.code).toBe("ENOSPC");
    } finally {
      open.mockRestore();
    }
    expect(existsSync(p)).toBe(false);
  });

  test("a cleanup that fails doesn't replace the write's error", async () => {
    const p = join(dir, "out.png");
    const { open } = failingHandle("ENOSPC", "ENOSPC: no space left");
    const rm = spyOn(fsp, "rm").mockImplementation(() => Promise.reject(new Error("rm failed")));
    try {
      const err = await writeNew(p, Buffer.from("x")).catch((e) => e);
      expect(err.code).toBe("ENOSPC");
      // Removed without first checking what the path leads to.
      expect(rm).toHaveBeenCalledWith(p, { force: true });
    } finally {
      open.mockRestore();
      rm.mockRestore();
    }
  });
});

describe("writeNewWhole", () => {
  let dir: string;
  beforeEach(() => {
    dir = tempDir();
  });
  afterEach(() => cleanDir(dir));

  test("writes the file with its mode; no temp file is left", async () => {
    const p = join(dir, "out.png");
    await writeNewWhole(p, Buffer.from("data"), 0o600);
    expect(readFileSync(p, "utf-8")).toBe("data");
    if (!IS_WINDOWS) expect(mode(p)).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["out.png"]);
  });

  // Most file systems take names of up to 255 bytes. Either name, with 40-odd characters
  // added for a temp file, would be over that.
  test.each([
    ["250 letters", `${"a".repeat(250)}.png`],
    ["80 CJK characters", `${"画".repeat(80)}.png`],
  ])("a name of %s is still written whole, through a temp file", async (_, name) => {
    const p = join(dir, name);
    const realOpen = fsp.open;
    const opened: string[] = [];
    const open = spyOn(fsp, "open").mockImplementation((async (
      ...args: Parameters<typeof realOpen>
    ) => {
      opened.push(String(args[0]));
      return realOpen(...args);
    }) as typeof realOpen);
    try {
      await writeNewWhole(p, Buffer.from("data"));
    } finally {
      open.mockRestore();
    }
    expect(readFileSync(p, "utf-8")).toBe("data");
    expect(opened).not.toContain(p);
    expect(readdirSync(dir)).toEqual([name]);
  });

  test("an existing file: OutputExistsError, the file kept, no temp file left", async () => {
    const p = join(dir, "out.png");
    writeFileSync(p, "keep me");
    const err = await writeNewWhole(p, Buffer.from("x")).catch((e) => e);
    expect(err).toBeInstanceOf(OutputExistsError);
    expect(readFileSync(p, "utf-8")).toBe("keep me");
    expect(readdirSync(dir)).toEqual(["out.png"]);
  });

  test("a failed write leaves nothing under the final name", async () => {
    const p = join(dir, "out.png");
    const realOpen = fsp.open;
    const open = spyOn(fsp, "open").mockImplementation((async (
      ...args: Parameters<typeof realOpen>
    ) => {
      const handle = await realOpen(...args);
      handle.writeFile = () =>
        Promise.reject(Object.assign(new Error("ENOSPC: no space left"), { code: "ENOSPC" }));
      return handle;
    }) as unknown as typeof fsp.open);
    try {
      const err = await writeNewWhole(p, Buffer.from("x")).catch((e) => e);
      expect(err.code).toBe("ENOSPC");
    } finally {
      open.mockRestore();
    }
    expect(readdirSync(dir)).toEqual([]);
  });

  test.each(["EPERM", "ENOTSUP"])(
    "where hard links aren't allowed (%s), the result is renamed into place: whole, no temp file left",
    async (code) => {
      const p = join(dir, "out.png");
      const link = spyOn(fsp, "link").mockImplementation(() =>
        Promise.reject(Object.assign(new Error(`${code}: no hard links`), { code })),
      );
      const realOpen = fsp.open;
      const opened: string[] = [];
      const open = spyOn(fsp, "open").mockImplementation((async (
        ...args: Parameters<typeof realOpen>
      ) => {
        opened.push(String(args[0]));
        return realOpen(...args);
      }) as typeof realOpen);
      try {
        await writeNewWhole(p, Buffer.from("data"), 0o644);
      } finally {
        link.mockRestore();
        open.mockRestore();
      }
      // Never opened under its final name, where a kill mid-write would leave it partial.
      expect(opened).not.toContain(p);
      expect(readFileSync(p, "utf-8")).toBe("data");
      if (!IS_WINDOWS) expect(mode(p)).toBe(0o644);
      expect(readdirSync(dir)).toEqual(["out.png"]);
    },
  );

  test("where hard links aren't allowed, a file there by then is refused and kept", async () => {
    const p = join(dir, "out.png");
    const link = spyOn(fsp, "link").mockImplementation(async () => {
      writeFileSync(p, "theirs"); // made by another writer meanwhile
      throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
    });
    let err: unknown;
    try {
      err = await writeNewWhole(p, Buffer.from("data")).catch((e) => e);
    } finally {
      link.mockRestore();
    }
    expect(err).toBeInstanceOf(OutputExistsError);
    expect(readFileSync(p, "utf-8")).toBe("theirs");
    expect(readdirSync(dir)).toEqual(["out.png"]);
  });

  test("where neither hard links nor the rename work, it falls back to a plain new file", async () => {
    const p = join(dir, "out.png");
    const link = spyOn(fsp, "link").mockImplementation(() =>
      Promise.reject(Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" })),
    );
    const rename = spyOn(fsp, "rename").mockImplementation(() =>
      Promise.reject(Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" })),
    );
    try {
      await writeNewWhole(p, Buffer.from("data"), 0o644);
      expect(rename).toHaveBeenCalledTimes(1);
    } finally {
      link.mockRestore();
      rename.mockRestore();
    }
    expect(readFileSync(p, "utf-8")).toBe("data");
    expect(readdirSync(dir)).toEqual(["out.png"]);
  });

  test("an EISDIR from link (exFAT on Windows) falls back, with the requested mode", async () => {
    const p = join(dir, "out.png");
    const link = spyOn(fsp, "link").mockImplementation(() =>
      Promise.reject(Object.assign(new Error("EISDIR: illegal operation"), { code: "EISDIR" })),
    );
    try {
      await writeNewWhole(p, Buffer.from("data"), 0o644);
    } finally {
      link.mockRestore();
    }
    expect(readFileSync(p, "utf-8")).toBe("data");
    if (!IS_WINDOWS) expect(mode(p)).toBe(0o644);
    expect(readdirSync(dir)).toEqual(["out.png"]);
  });

  test("a temp file that can't be deleted after the link doesn't fail the call", async () => {
    const p = join(dir, "out.png");
    const realRm = fsp.rm;
    const rm = spyOn(fsp, "rm").mockImplementation(((path: string, ...rest: unknown[]) =>
      String(path).endsWith(".tmp")
        ? Promise.reject(Object.assign(new Error("EBUSY"), { code: "EBUSY" }))
        : (realRm as Function)(path, ...rest)) as unknown as typeof fsp.rm);
    try {
      await writeNewWhole(p, Buffer.from("data"));
    } finally {
      rm.mockRestore();
    }
    expect(readFileSync(p, "utf-8")).toBe("data");
  });

  test("a failing sync is rethrown unchanged, even if close fails too, and the temp file goes", async () => {
    const p = join(dir, "out.png");
    const realOpen = fsp.open;
    const open = spyOn(fsp, "open").mockImplementation((async (
      ...args: Parameters<typeof realOpen>
    ) => {
      const handle = await realOpen(...args);
      const realClose = handle.close.bind(handle);
      handle.sync = () => Promise.reject(Object.assign(new Error("EIO: sync"), { code: "EIO" }));
      let first = true;
      handle.close = async () => {
        await realClose();
        if (first) {
          first = false;
          throw new Error("close failed");
        }
      };
      return handle;
    }) as unknown as typeof fsp.open);
    try {
      const err = await writeNewWhole(p, Buffer.from("x")).catch((e) => e);
      expect(err.code).toBe("EIO");
    } finally {
      open.mockRestore();
    }
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("checkFolderWritable", () => {
  let dir: string;
  beforeEach(() => {
    dir = tempDir();
  });
  afterEach(() => cleanDir(dir));

  test("a missing folder is fine", async () => {
    await expect(checkFolderWritable(join(dir, "nope"))).resolves.toBeUndefined();
  });

  test("a file where the folder should be is ENOTDIR", async () => {
    const p = join(dir, "file");
    writeFileSync(p, "x");
    const err = await checkFolderWritable(p).catch((e) => e);
    expect(err.message).toBe(`${p} is not a folder`);
    expect(err.code).toBe("ENOTDIR");
  });

  // Windows ignores the read-only flag on folders; the e2e tests deny writes with an ACL there.
  test.skipIf(IS_ROOT || IS_WINDOWS)("a 0555 folder is a FolderNotWritableError", async () => {
    const p = join(dir, "locked");
    mkdirSync(p);
    chmodSync(p, 0o555);
    try {
      const err = await checkFolderWritable(p).catch((e) => e);
      expect(err).toBeInstanceOf(FolderNotWritableError);
      expect(err.message).toBe(`the folder ${p} is not writable (EACCES)`);
    } finally {
      chmodSync(p, 0o755);
    }
  });
});

describe("writeFileAtomic syncing", () => {
  test("syncs the temp file before renaming it", async () => {
    const dir = tempDir();
    const { calls, restore } = recordCalls();
    try {
      await writeFileAtomic(join(dir, "c.json"), "{}");
    } finally {
      restore();
      cleanDir(dir);
    }
    expect(calls).toEqual(["sync", "synced", "close", "rename"]);
  });
});

/** What writeSync throws while a non-blocking pipe is full. */
const eagain = () =>
  Object.assign(new Error("EAGAIN: resource temporarily unavailable"), { code: "EAGAIN" });

/**
 * Stands in for writeSync to a pipe that takes `chunk` bytes per write and is full
 * (EAGAIN) while `full()` says so; the bytes it took are in `written`.
 */
function fakePipe(full: () => boolean, chunk = 3) {
  const written: Buffer[] = [];
  const write = spyOn(fs, "writeSync").mockImplementation(((
    fd: number,
    data: Uint8Array,
    offset: number,
  ) => {
    expect(fd).toBe(1);
    if (full()) throw eagain();
    const taken = data.subarray(offset, offset + chunk);
    written.push(Buffer.from(taken));
    return taken.length;
  }) as typeof fs.writeSync);
  return { write, text: () => Buffer.concat(written).toString() };
}

describe("writeAll", () => {
  test("writes every byte before resolving, through short writes and a full pipe (EAGAIN)", async () => {
    let calls = 0;
    const pipe = fakePipe(() => ++calls % 2 === 0); // every other write: not caught up yet
    try {
      await writeAll(1, "héllo wörld\n");
    } finally {
      pipe.write.mockRestore();
    }
    expect(pipe.text()).toBe("héllo wörld\n");
  });

  test("a full pipe doesn't block: signal listeners can run while it waits", async () => {
    let listenerRan = false;
    setTimeout(() => (listenerRan = true), 0); // a signal listener, waiting for its turn
    let calls = 0;
    // Full until the listener has run. A writer that never lets it run gets through
    // after 100 tries, so the test fails instead of hanging.
    const pipe = fakePipe(() => !listenerRan && ++calls < 100, 1000);
    try {
      await writeAll(1, "results\n");
    } finally {
      pipe.write.mockRestore();
    }
    expect(pipe.text()).toBe("results\n");
    expect(calls).toBeLessThan(100);
  });

  test("gives up, leaving the rest unwritten, once `stop` is aborted while the pipe is full", async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 5);
    let calls = 0;
    // Takes 3 bytes, then stays full. A writer that ignores `stop` gets through after
    // 200 tries, so the test fails instead of hanging.
    const pipe = fakePipe(() => ++calls > 1 && calls < 200);
    try {
      await writeAll(1, "results\n", stop.signal);
    } finally {
      pipe.write.mockRestore();
    }
    expect(pipe.text()).toBe("res");
  });

  // EOF is how libuv reports a closed pipe on Windows (ERROR_BROKEN_PIPE).
  test.each(["EPIPE", "EOF"])(
    "a reader that went away (%s) stops the writing quietly",
    async (code) => {
      const write = spyOn(fs, "writeSync").mockImplementation(() => {
        throw Object.assign(new Error(`${code}: broken pipe`), { code });
      });
      try {
        await expect(writeAll(1, "lost\n")).resolves.toBeUndefined();
        expect(write).toHaveBeenCalledTimes(1);
      } finally {
        write.mockRestore();
      }
    },
  );

  test("any other error, such as a full disk after a partial write, rejects", async () => {
    let calls = 0;
    const write = spyOn(fs, "writeSync").mockImplementation(((
      _fd: number,
      data: Uint8Array,
      offset: number,
    ) => {
      if (++calls === 1) return Math.min(8, data.length - offset);
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    }) as typeof fs.writeSync);
    try {
      const err = await writeAll(1, '{"results":[]}\n').catch((e) => e);
      expect(err.code).toBe("ENOSPC");
      expect(err.message).toBe("ENOSPC: no space left on device, write");
      expect(write).toHaveBeenCalledTimes(2);
    } finally {
      write.mockRestore();
    }
  });
});
