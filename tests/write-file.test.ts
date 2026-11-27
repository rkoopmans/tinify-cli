import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  chownSync,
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

import { writeFileAtomic } from "../src/write-file";
import { cleanDir, tempDir } from "./helpers";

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
    "if the owner or group can't be kept, the original is left untouched",
    async () => {
      const path = join(dir, "img.png");
      writeFileSync(path, "old");
      chownSync(path, process.getuid!(), otherGroup!);
      const chown = spyOn(fsp, "chown").mockImplementation(() =>
        Promise.reject(
          Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" }),
        ),
      );
      try {
        const err = await writeFileAtomic(path, "new").catch((e) => e);
        expect(err.message).toContain("owner and group");
        expect(err.code).toBe("EPERM");
      } finally {
        chown.mockRestore();
      }
      expect(readFileSync(path, "utf-8")).toBe("old");
      expect(statSync(path).gid).toBe(otherGroup!);
      expect(readdirSync(dir)).toEqual(["img.png"]);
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
