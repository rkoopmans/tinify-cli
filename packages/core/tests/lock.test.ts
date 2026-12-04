import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import * as fsp from "node:fs/promises";
import { join } from "node:path";

import { lockFiles } from "../src/lock";
import { cleanDir, IS_WINDOWS, tempDir } from "./helpers";

const lockPath = (dir: string, key: string) =>
  join(dir, `${createHash("sha256").update(key).digest("hex")}.lock`);

/** What one of this process's acquisitions writes: its pid, then a random part. */
const TOKEN = new RegExp(`^${process.pid} [0-9a-f]{16}$`);

describe("lockFiles", () => {
  let root: string;
  let dir: string;
  beforeEach(() => {
    root = tempDir();
    dir = join(root, "locks");
  });
  afterEach(() => cleanDir(root));

  test("a second lock on the same key waits for the first's release", async () => {
    const lock = lockFiles(dir);
    const events: string[] = [];
    const release1 = await lock("/a/b.png");
    events.push("1 acquired");
    const second = lock("/a/b.png").then(async (release2) => {
      events.push("2 acquired");
      await release2();
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(events).toEqual(["1 acquired"]);
    events.push("1 released");
    await release1();
    await second;
    expect(events).toEqual(["1 acquired", "1 released", "2 acquired"]);
  });

  test("different keys don't wait for each other", async () => {
    const lock = lockFiles(dir);
    const release1 = await lock("/a.png");
    const release2 = await lock("/b.png");
    await release1();
    await release2();
  });

  test("creates the folder, holds the pid and a random part in a 0600 file, and release deletes it", async () => {
    const release = await lockFiles(dir)("/a.png");
    const path = lockPath(dir, "/a.png");
    expect(readFileSync(path, "utf-8")).toMatch(TOKEN);
    if (!IS_WINDOWS) {
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    }
    await release();
    expect(readdirSync(dir)).toEqual([]);
    // A second release, the file being gone already, doesn't throw.
    await release();
  });

  test("a lock left by a process that is gone is taken over", async () => {
    const lock = lockFiles(dir);
    await (
      await lock("/warm.png")
    )(); // creates the folder
    writeFileSync(lockPath(dir, "/a.png"), "2147483646");
    const release = await lock("/a.png");
    expect(readFileSync(lockPath(dir, "/a.png"), "utf-8")).toMatch(TOKEN);
    await release();
  });

  test("two contenders taking over one stale lock never both hold it", async () => {
    const lock = lockFiles(dir, { retryMs: 5, giveUpMs: 5000 });
    mkdirSync(dir);
    const path = lockPath(dir, "/a.png");
    writeFileSync(path, "2147483646"); // a process that is gone
    // The first contender to delete the stale lock pauses just before it does, until the
    // second holds the lock or 300 ms have passed.
    const realRm = fsp.rm;
    const firstAtRm = Promise.withResolvers<void>();
    const secondHolds = Promise.withResolvers<void>();
    let rmCalls = 0;
    const rm = spyOn(fsp, "rm").mockImplementation((async (...args: Parameters<typeof realRm>) => {
      if (String(args[0]) === path && ++rmCalls === 1) {
        firstAtRm.resolve();
        await Promise.race([secondHolds.promise, Bun.sleep(300)]);
      }
      return realRm(...args);
    }) as typeof realRm);
    let holding = 0;
    let most = 0;
    const take = async (then?: () => void) => {
      const release = await lock("/a.png");
      most = Math.max(most, ++holding);
      then?.();
      await Bun.sleep(50);
      holding--;
      await release();
    };
    try {
      const first = take();
      await firstAtRm.promise;
      const second = take(() => secondHolds.resolve());
      await Promise.all([first, second]);
    } finally {
      rm.mockRestore();
    }
    expect(most).toBe(1);
    expect(existsSync(path)).toBe(false);
  });

  test("a release never deletes a lock another contender holds by then", async () => {
    const lock = lockFiles(dir, { retryMs: 5, giveUpMs: 100 });
    const releaseFirst = await lock("/a.png");
    const path = lockPath(dir, "/a.png");
    // Held so long that it counts as stale: the second takes it over.
    const old = new Date(Date.now() - 11 * 60 * 1000);
    utimesSync(path, old, old);
    const releaseSecond = await lock("/a.png");
    const held = readFileSync(path, "utf-8");
    // The first holder's late release leaves the second's lock alone.
    await releaseFirst();
    expect(readFileSync(path, "utf-8")).toBe(held);
    await expect(lock("/a.png")).rejects.toThrow("couldn't lock /a.png");
    await releaseSecond();
    expect(existsSync(path)).toBe(false);
  });

  test("a takeover waits for another's .break, and deletes one left over 10 s ago", async () => {
    const lock = lockFiles(dir, { retryMs: 5, giveUpMs: 100 });
    mkdirSync(dir);
    const path = lockPath(dir, "/a.png");
    writeFileSync(path, "2147483646"); // a process that is gone
    writeFileSync(`${path}.break`, "2147483646 00");
    await expect(lock("/a.png")).rejects.toThrow("couldn't lock /a.png");
    expect(readFileSync(path, "utf-8")).toBe("2147483646");
    // Its holder died while taking the lock over.
    const old = new Date(Date.now() - 11_000);
    utimesSync(`${path}.break`, old, old);
    const release = await lock("/a.png");
    expect(readFileSync(path, "utf-8")).toMatch(TOKEN);
    await release();
    expect(readdirSync(dir)).toEqual([]);
  });

  test("a lock held by a live process is held until the give-up, which names the lock file", async () => {
    const lock = lockFiles(dir, { retryMs: 5, giveUpMs: 100 });
    mkdirSync(dir);
    writeFileSync(lockPath(dir, "/a.png"), String(process.pid));
    const err = await lock("/a.png").catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe(
      `couldn't lock /a.png: another process held it for 0.1 seconds (lock file ${lockPath(dir, "/a.png")})`,
    );
    expect(readFileSync(lockPath(dir, "/a.png"), "utf-8")).toBe(String(process.pid));
  });

  // Windows has no pid 1: kill gives ESRCH there.
  test.skipIf(IS_WINDOWS)(
    "a lock held by a process that isn't ours to signal is held",
    async () => {
      const lock = lockFiles(dir, { retryMs: 5, giveUpMs: 100 });
      mkdirSync(dir);
      writeFileSync(lockPath(dir, "/a.png"), "1");
      await expect(lock("/a.png")).rejects.toThrow("couldn't lock /a.png");
      expect(readFileSync(lockPath(dir, "/a.png"), "utf-8")).toBe("1");
    },
  );

  // On Windows an EACCES read, like EPERM, means the file is being deleted: it is retried.
  test.each(IS_WINDOWS ? ["EISDIR"] : ["EACCES", "EISDIR"])(
    "a lock file that can't be read (%s) rejects instead of spinning",
    async (code) => {
      const lock = lockFiles(dir, { retryMs: 5, giveUpMs: 100 });
      mkdirSync(dir);
      writeFileSync(lockPath(dir, "/a.png"), String(process.pid));
      const readFile = spyOn(fsp, "readFile").mockImplementation((() =>
        Promise.reject(
          Object.assign(new Error(`${code}: can't read`), { code }),
        )) as unknown as typeof fsp.readFile);
      try {
        const err = await lock("/a.png").catch((e) => e);
        expect(err.code).toBe(code);
        expect(readFile.mock.calls.length).toBeLessThan(5);
      } finally {
        readFile.mockRestore();
      }
    },
  );

  test.each(["0", "99999999999", "-5", "12abc"])(
    "content %p isn't a pid: the lock is taken over once 5 s old",
    async (content) => {
      const lock = lockFiles(dir, { retryMs: 5, giveUpMs: 100 });
      mkdirSync(dir);
      const path = lockPath(dir, "/a.png");
      writeFileSync(path, content);
      await expect(lock("/a.png")).rejects.toThrow("couldn't lock /a.png");
      const old = new Date(Date.now() - 6000);
      utimesSync(path, old, old);
      await (
        await lock("/a.png")
      )();
    },
  );

  test("a lock over 10 minutes old is taken over even if its pid is alive", async () => {
    const lock = lockFiles(dir, { retryMs: 5, giveUpMs: 100 });
    mkdirSync(dir);
    const path = lockPath(dir, "/a.png");
    writeFileSync(path, String(process.pid));
    const old = new Date(Date.now() - 11 * 60 * 1000);
    utimesSync(path, old, old);
    const release = await lock("/a.png");
    expect(readFileSync(path, "utf-8")).toMatch(TOKEN);
    await release();
  });

  test("a lock file with no pid is held while fresh and taken over once 5 s old", async () => {
    const lock = lockFiles(dir, { retryMs: 5, giveUpMs: 60 });
    await (
      await lock("/warm.png")
    )();
    const path = lockPath(dir, "/a.png");
    writeFileSync(path, "");
    await expect(lock("/a.png")).rejects.toThrow("couldn't lock /a.png");

    const old = new Date(Date.now() - 6000);
    utimesSync(path, old, old);
    const release = await lock("/a.png");
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf-8")).toMatch(TOKEN);
    await release();
  });

  test("on Windows, an EPERM read of a delete-pending lock is retried, not rethrown", async () => {
    const lock = lockFiles(dir, { retryMs: 5, giveUpMs: 1000 });
    mkdirSync(dir);
    const path = lockPath(dir, "/a.png");
    writeFileSync(path, String(process.pid));
    const platform = spyOnPlatform("win32");
    let reads = 0;
    const readFile = spyOn(fsp, "readFile").mockImplementation((async () => {
      if (++reads <= 2) {
        throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
      }
      rmSync(path);
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    }) as unknown as typeof fsp.readFile);
    try {
      const release = await lock("/a.png");
      expect(reads).toBe(3);
      await release();
    } finally {
      readFile.mockRestore();
      platform();
    }
  });

  test("on other platforms an EPERM read still rejects", async () => {
    if (process.platform === "win32") return;
    const lock = lockFiles(dir, { retryMs: 5, giveUpMs: 100 });
    mkdirSync(dir);
    writeFileSync(lockPath(dir, "/a.png"), String(process.pid));
    const readFile = spyOn(fsp, "readFile").mockImplementation((() =>
      Promise.reject(
        Object.assign(new Error("EPERM"), { code: "EPERM" }),
      )) as unknown as typeof fsp.readFile);
    try {
      await expect(lock("/a.png")).rejects.toMatchObject({ code: "EPERM" });
    } finally {
      readFile.mockRestore();
    }
  });

  test("a lock that keeps vanishing at the read but can't be created doesn't busy-spin", async () => {
    const lock = lockFiles(dir, { retryMs: 5, giveUpMs: 100 });
    mkdirSync(dir);
    const readFile = spyOn(fsp, "readFile").mockImplementation((() =>
      Promise.reject(
        Object.assign(new Error("ENOENT"), { code: "ENOENT" }),
      )) as unknown as typeof fsp.readFile);
    const open = spyOn(fsp, "open").mockImplementation((() =>
      Promise.reject(
        Object.assign(new Error("EEXIST"), { code: "EEXIST" }),
      )) as unknown as typeof fsp.open);
    try {
      await expect(lock("/a.png")).rejects.toThrow("couldn't lock /a.png");
      // Without a sleep every other round, this would be in the tens of thousands.
      expect(open.mock.calls.length).toBeLessThan(100);
    } finally {
      readFile.mockRestore();
      open.mockRestore();
    }
  });
});

function spyOnPlatform(value: string): () => void {
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value });
  return () => Object.defineProperty(process, "platform", original);
}
