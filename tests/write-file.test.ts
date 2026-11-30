import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  chownSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import * as fsp from "node:fs/promises";
import { join } from "node:path";

import { FolderNotWritableError } from "../src/errors";
import { writeFileAtomic } from "../src/write-file";
import { cleanDir, IS_ROOT, IS_WINDOWS, tempDir } from "./helpers";

const mode = (path: string) => statSync(path).mode & 0o777;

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

  // Windows has no mode bits beyond read-only; tests/e2e covers it there.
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
        `couldn't keep the owner and group of ${realpathSync(path)} (EPERM): it now belongs to ` +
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
        `couldn't keep the owner and group of ${realpathSync(path)} (EPERM): it now belongs to ` +
          `${process.getuid!()}:${otherGroup} instead of 12345:${otherGroup}`,
      ]);
    },
  );

  // Windows ignores the read-only flag on folders; tests/e2e denies writes with an ACL there.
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
