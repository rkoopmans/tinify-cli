import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import {
  chmodSync,
  chownSync,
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
import * as fsp from "node:fs/promises";
import { join } from "node:path";

import { FolderNotWritableError, PartialWriteError } from "../src/errors";
import { checkFolderWritable, writeFileAtomic, writeInPlace, writeNew } from "../src/write-file";
import { cleanDir, tempDir } from "./helpers";

const mode = (path: string) => statSync(path).mode & 0o777;

const root = process.getuid?.() === 0;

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

/** A group this user is in besides the one new files get, to give a file another group. */
const otherGroup = process.getgroups?.().find((g) => g !== process.getegid?.());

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

  test.skipIf(otherGroup === undefined)("replacing a file keeps its owner and group", async () => {
    const path = join(dir, "img.png");
    writeFileSync(path, "old");
    chownSync(path, process.getuid!(), otherGroup!);
    chmodSync(path, 0o640);

    await writeFileAtomic(path, "new");

    expect(readFileSync(path, "utf-8")).toBe("new");
    expect(statSync(path).gid).toBe(otherGroup!);
    expect(mode(path)).toBe(0o640);
  });

  test.skipIf(otherGroup === undefined)(
    "if the owner and group can't be kept, the file is written anyway, with a warning",
    async () => {
      const path = join(dir, "img.png");
      writeFileSync(path, "old");
      chownSync(path, process.getuid!(), otherGroup!);
      const chown = spyOn(fsp, "chown").mockImplementation(() =>
        Promise.reject(
          Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" }),
        ),
      );
      const warnings: string[] = [];
      try {
        await writeFileAtomic(path, "new", { warn: (message) => warnings.push(message) });
      } finally {
        chown.mockRestore();
      }
      expect(readFileSync(path, "utf-8")).toBe("new");
      expect(statSync(path).gid).toBe(process.getegid!());
      expect(warnings).toEqual([
        `couldn't keep the owner and group of ${path} (EPERM): it now belongs to ` +
          `${process.getuid!()}:${process.getegid!()} instead of ${process.getuid!()}:${otherGroup}`,
      ]);
      expect(readdirSync(dir)).toEqual(["img.png"]);
    },
  );

  test.skipIf(otherGroup === undefined)(
    "if only the owner can't be kept, the group still is",
    async () => {
      const path = join(dir, "img.png");
      writeFileSync(path, "old");
      chownSync(path, process.getuid!(), otherGroup!);
      // As for a file of another user: only root may give the file to them.
      const realChown = fsp.chown;
      const chown = spyOn(fsp, "chown").mockImplementation((file, uid, gid) =>
        uid === process.getuid!()
          ? realChown(file, uid, gid)
          : Promise.reject(Object.assign(new Error("EPERM"), { code: "EPERM" })),
      );
      // The file seems to belong to user 12345.
      const original = Object.assign(statSync(path), { uid: 12345 });
      const stat = spyOn(fsp, "stat");
      stat.mockImplementationOnce((async () => original) as unknown as typeof fsp.stat);
      const warnings: string[] = [];
      try {
        await writeFileAtomic(path, "new", { warn: (message) => warnings.push(message) });
      } finally {
        chown.mockRestore();
        stat.mockRestore();
      }
      expect(readFileSync(path, "utf-8")).toBe("new");
      expect(statSync(path).gid).toBe(otherGroup!);
      expect(warnings).toEqual([
        `couldn't keep the owner and group of ${path} (EPERM): it now belongs to ` +
          `${process.getuid!()}:${otherGroup} instead of 12345:${otherGroup}`,
      ]);
    },
  );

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
    symlinkSync(target, link);
    await writeInPlace(link, Buffer.from("new"));
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf-8")).toBe("new");
  });

  test("keeps the permissions", async () => {
    const a = join(dir, "a.png");
    writeFileSync(a, "old");
    chmodSync(a, 0o640);
    await writeInPlace(a, Buffer.from("new"));
    expect(mode(a)).toBe(0o640);
  });

  test.skipIf(root)(
    "a write-protected file is refused with EACCES and left unchanged",
    async () => {
      const a = join(dir, "a.png");
      writeFileSync(a, "old");
      chmodSync(a, 0o444);
      const err = await writeInPlace(a, Buffer.from("new")).catch((e) => e);
      expect(err.code).toBe("EACCES");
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
    expect(calls).toEqual(["sync", "close"]);
  });

  test("a failure after opening is a PartialWriteError with the errno code", async () => {
    const { handle, open } = failingHandle("EIO", "EIO: i/o error");
    try {
      const err = await writeInPlace(join(dir, "a.png"), Buffer.from("x")).catch((e) => e);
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
