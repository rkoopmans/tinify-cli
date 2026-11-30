import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { join } from "node:path";

import { FolderNotWritableError, InputReplacedError, PartialWriteError } from "../src/errors";
import {
  checkFolderWritable,
  writeAllSync,
  writeFileAtomic,
  writeInPlace,
  writeNew,
} from "../src/write-file";
import { cleanDir, tempDir } from "./helpers";

const mode = (path: string) => statSync(path).mode & 0o777;

const root = process.getuid?.() === 0;

/** The identity writeInPlace expects: the file `path` leads to now. */
const identity = (path: string) => {
  const { dev, ino } = statSync(path);
  return { dev, ino };
};

/** Spies on open and rename, recording the order of sync, close and rename calls. */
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
function failingHandle(code: string, message: string, path?: string) {
  const handle = {
    stat: () => (path ? fsp.stat(path) : Promise.resolve({ dev: 1, ino: 1 })),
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

  test("replaces an existing file, keeping its permissions", async () => {
    const path = join(dir, "img.png");
    writeFileSync(path, "old");
    chmodSync(path, 0o640);
    await writeFileAtomic(path, "new");
    expect(readFileSync(path, "utf-8")).toBe("new");
    expect(mode(path)).toBe(0o640);
  });

  test("an explicit mode wins over the existing permissions", async () => {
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
    symlinkSync(target, link);
    await writeFileAtomic(link, "new");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf-8")).toBe("new");
  });

  test.skipIf(process.getuid?.() === 0)(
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
        expect(err.message).toBe(`the folder ${sub} is not writable (EACCES)`);
        expect(readFileSync(path, "utf-8")).toBe("old");
      } finally {
        chmodSync(sub, 0o755);
      }
    },
  );

  test.skipIf(process.getuid?.() === 0)(
    "a write-protected file is refused and left unchanged, as a plain write would",
    async () => {
      const path = join(dir, "img.png");
      writeFileSync(path, "old");
      chmodSync(path, 0o444);

      const err = await writeFileAtomic(path, "new").catch((e) => e);

      expect(err.code).toBe("EACCES");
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

    await writeInPlace(a, Buffer.from("new"), identity(a));

    expect(readFileSync(a, "utf-8")).toBe("new");
    expect(readFileSync(b, "utf-8")).toBe("new");
    expect(statSync(a).ino).toBe(inoBefore);
  });

  test("a result larger than the original grows the file", async () => {
    const a = join(dir, "a.png");
    writeFileSync(a, "old");
    await writeInPlace(a, Buffer.from("much longer result"), identity(a));
    expect(readFileSync(a, "utf-8")).toBe("much longer result");
  });

  test("through a symlink: the target gets the bytes, the link stays", async () => {
    const target = join(dir, "real.png");
    const link = join(dir, "link.png");
    writeFileSync(target, "old");
    symlinkSync(target, link);
    await writeInPlace(link, Buffer.from("new"), identity(target));
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf-8")).toBe("new");
  });

  test("keeps the permissions", async () => {
    const a = join(dir, "a.png");
    writeFileSync(a, "old");
    chmodSync(a, 0o640);
    await writeInPlace(a, Buffer.from("new"), identity(a));
    expect(mode(a)).toBe(0o640);
  });

  test.skipIf(root)(
    "a write-protected file is refused with EACCES and left unchanged",
    async () => {
      const a = join(dir, "a.png");
      writeFileSync(a, "old");
      chmodSync(a, 0o444);
      const err = await writeInPlace(a, Buffer.from("new"), identity(a)).catch((e) => e);
      expect(err.code).toBe("EACCES");
      expect(err).not.toBeInstanceOf(PartialWriteError);
      expect(readFileSync(a, "utf-8")).toBe("old");
    },
  );

  test("a path that no longer leads to the expected file is left alone", async () => {
    const a = join(dir, "a.png");
    const other = join(dir, "other.png");
    writeFileSync(a, "old");
    writeFileSync(other, "someone else's");
    const err = await writeInPlace(a, Buffer.from("new"), identity(other)).catch((e) => e);
    expect(err).toBeInstanceOf(InputReplacedError);
    expect(err.message).toBe(`${a} is no longer the file that was uploaded; left as it is`);
    expect(readFileSync(a, "utf-8")).toBe("old");
    expect(readFileSync(other, "utf-8")).toBe("someone else's");
  });

  test("syncs before closing", async () => {
    const a = join(dir, "a.png");
    writeFileSync(a, "old");
    const { calls, restore } = recordCalls();
    try {
      await writeInPlace(a, Buffer.from("new"), identity(a));
    } finally {
      restore();
    }
    expect(calls).toEqual(["sync", "close"]);
  });

  test("a failure after opening is a PartialWriteError with the errno code", async () => {
    const a = join(dir, "a.png");
    writeFileSync(a, "old");
    const { handle, open } = failingHandle("EIO", "EIO: i/o error", a);
    try {
      const err = await writeInPlace(a, Buffer.from("x"), identity(a)).catch((e) => e);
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
    const { handle, open } = failingHandle("ENOSPC", "ENOSPC: no space left", a);
    handle.close.mockImplementation(() => Promise.reject(new Error("close failed")));
    try {
      const err = await writeInPlace(a, Buffer.from("x"), identity(a)).catch((e) => e);
      expect(err).toBeInstanceOf(PartialWriteError);
      expect(err.code).toBe("ENOSPC");
    } finally {
      open.mockRestore();
    }
  });
});

describe("writeNew", () => {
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
    expect(calls).toEqual(["sync", "close"]);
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

  test("a file another process put in place of the failed one is not removed", async () => {
    const p = join(dir, "out.png");
    const theirs = join(dir, "theirs.png");
    writeFileSync(theirs, "someone else's");
    const realOpen = fsp.open;
    const open = spyOn(fsp, "open").mockImplementation((async (
      ...args: Parameters<typeof realOpen>
    ) => {
      const handle = await realOpen(...args);
      handle.writeFile = async () => {
        fs.renameSync(theirs, p);
        throw Object.assign(new Error("ENOSPC: no space left"), { code: "ENOSPC" });
      };
      return handle;
    }) as unknown as typeof fsp.open);
    try {
      const err = await writeNew(p, Buffer.from("x")).catch((e) => e);
      expect(err.code).toBe("ENOSPC");
    } finally {
      open.mockRestore();
    }
    expect(readFileSync(p, "utf-8")).toBe("someone else's");
  });

  test("a cleanup that fails doesn't replace the write's error", async () => {
    const p = join(dir, "out.png");
    writeFileSync(p, "partial");
    const { open } = failingHandle("ENOSPC", "ENOSPC: no space left", p);
    const rm = spyOn(fsp, "rm").mockImplementation(() => Promise.reject(new Error("rm failed")));
    try {
      const err = await writeNew(p, Buffer.from("x")).catch((e) => e);
      expect(err.code).toBe("ENOSPC");
    } finally {
      open.mockRestore();
      rm.mockRestore();
    }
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

  test.skipIf(root)("a 0555 folder is a FolderNotWritableError", async () => {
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
    expect(calls).toEqual(["sync", "close", "rename"]);
  });
});

/** What writeSync throws while a non-blocking pipe is full. */
const eagain = () =>
  Object.assign(new Error("EAGAIN: resource temporarily unavailable"), { code: "EAGAIN" });

describe("writeAllSync", () => {
  test("writes every byte before returning, through short writes and a full pipe (EAGAIN)", () => {
    const written: Buffer[] = [];
    let calls = 0;
    const write = spyOn(fs, "writeSync").mockImplementation(((
      fd: number,
      data: Uint8Array,
      offset: number,
    ) => {
      expect(fd).toBe(1);
      if (++calls % 2 === 0) throw eagain(); // the reader hasn't caught up yet
      const chunk = data.subarray(offset, offset + 3); // the pipe takes 3 bytes
      written.push(Buffer.from(chunk));
      return chunk.length;
    }) as typeof fs.writeSync);
    try {
      writeAllSync(1, "héllo wörld\n");
    } finally {
      write.mockRestore();
    }
    expect(Buffer.concat(written).toString()).toBe("héllo wörld\n");
  });

  test("any other error stops writing, as console.log does: the output is lost either way", () => {
    const write = spyOn(fs, "writeSync").mockImplementation(() => {
      throw Object.assign(new Error("EPIPE: broken pipe"), { code: "EPIPE" });
    });
    try {
      expect(() => writeAllSync(1, "lost\n")).not.toThrow();
      expect(write).toHaveBeenCalledTimes(1);
    } finally {
      write.mockRestore();
    }
  });
});
