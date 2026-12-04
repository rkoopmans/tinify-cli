import { createHash, randomBytes } from "node:crypto";
import { mkdir, open, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** How long to wait between tries, and how long to try before giving up. */
export interface LockTimings {
  retryMs?: number;
  giveUpMs?: number;
}

// A lock file with no pid in it was left by a writer that died between creating the
// file and writing its pid; it counts as stale once it is this old.
const EMPTY_LOCK_STALE_MS = 5000;

// Whatever pid it holds, a lock this old is stale.
const OLD_LOCK_STALE_MS = 10 * 60 * 1000;
const MAX_PID = 2_147_483_647;

// A `.break` file is held for the milliseconds a takeover or a release takes. One this
// old was left by a process that died while holding it.
const BREAK_STALE_MS = 10_000;

/** What a lock file holds: the pid, then the random part of one acquisition's token. */
const HOLDER = /^(\d+)(?: [0-9a-f]+)?$/;

/**
 * Locks between processes, by key (for example an original's real path). Locking
 * creates `<dir>/<sha256(key)>.lock` exclusively, holding a token of its own (this
 * process's pid and a random part), and returns a function that releases the lock by
 * deleting the file, if it still holds that token.
 *
 * While another process holds the lock, this retries every 25 ms and gives up with an
 * Error after 30 s. A lock whose process is gone is taken over. A process that exists
 * but isn't ours to signal (EPERM) still holds its lock.
 *
 * A lock file is only ever deleted while holding `<lock>.break`, also created
 * exclusively: a takeover checks under it that the lock is still the stale one it found,
 * then deletes it and creates its own; a release checks its token under it. So two
 * contenders can't both take over one stale lock, and a release can't delete a lock
 * that was taken over from it. A `.break` file over 10 s old is deleted, since its holder
 * died; two contenders deleting the same one at once is the race left, accepted: it needs
 * a process to die in the milliseconds it holds one.
 */
export function lockFiles(
  dir: string,
  { retryMs = 25, giveUpMs = 30_000 }: LockTimings = {},
): (key: string) => Promise<() => Promise<void>> {
  return async (key) => {
    const path = join(dir, `${createHash("sha256").update(key).digest("hex")}.lock`);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const token = `${process.pid} ${randomBytes(8).toString("hex")}`;
    const release = () => releaseLock(path, token, retryMs, giveUpMs);
    const deadline = Date.now() + giveUpMs;
    let justReleased = false;
    for (;;) {
      if (await tryCreate(path, token)) return release;
      // Another process holds it, or has just released it. Only a missing file means
      // released; any other read error (EACCES, EISDIR) propagates, except on Windows,
      // where EPERM or EACCES means the file is held or being deleted ("delete pending").
      let busy = false;
      const holder = await readFile(path, "utf-8").catch((err) => {
        const { code } = err as NodeJS.ErrnoException;
        if (code === "ENOENT") return undefined;
        if (process.platform === "win32" && (code === "EPERM" || code === "EACCES")) {
          busy = true;
          return undefined;
        }
        throw err;
      });
      if (holder !== undefined && (await isStale(path, holder))) {
        if (await takeOver(path, holder, token)) return release;
        // Another contender is taking it over, or did: see what it left.
        justReleased = false;
        await sleep(retryMs);
      } else if (holder === undefined && !busy && !justReleased) {
        // Released meanwhile: try again at once, but only once in a row.
        justReleased = true;
      } else {
        justReleased = false;
        await sleep(retryMs);
      }
      // Every path round the loop passes the deadline.
      if (Date.now() >= deadline) {
        throw new Error(
          `couldn't lock ${key}: another process held it for ${giveUpMs / 1000} seconds (lock file ${path})`,
        );
      }
    }
  };
}

/**
 * Under `.break`, replaces the stale lock that held `holder` with one holding `token`.
 * False if another contender holds `.break`, or the lock is no longer that stale one.
 */
async function takeOver(path: string, holder: string, token: string): Promise<boolean> {
  const taken = await underBreak(path, token, async () => {
    // Any error reading it again: not taken over now; the next round reads it again.
    const now = await readFile(path, "utf-8").catch(() => undefined);
    if (now !== holder || !(await isStale(path, now))) return false;
    await rm(path, { force: true });
    return tryCreate(path, token);
  });
  return taken === true;
}

/**
 * Deletes the lock if it still holds `token`, under `.break` like a takeover, so it can't
 * delete a lock taken over from it meanwhile. Waits for another holder of `.break` as
 * a lock does, and gives up with an Error after `giveUpMs`.
 */
async function releaseLock(
  path: string,
  token: string,
  retryMs: number,
  giveUpMs: number,
): Promise<void> {
  const deadline = Date.now() + giveUpMs;
  for (;;) {
    const done = await underBreak(path, token, async () => {
      if ((await readFile(path, "utf-8").catch(() => undefined)) === token) {
        await rm(path, { force: true });
      }
      return true;
    });
    if (done) return;
    if (Date.now() >= deadline) throw new Error(`couldn't release the lock file ${path}`);
    await sleep(retryMs);
  }
}

/**
 * `fn`'s value, run while holding `<path>.break`; undefined at once if another process
 * holds it. One older than BREAK_STALE_MS is deleted first, for the next try.
 */
async function underBreak<T>(
  path: string,
  token: string,
  fn: () => Promise<T>,
): Promise<T | undefined> {
  const breaker = `${path}.break`;
  if (!(await tryCreate(breaker, token))) {
    const info = await stat(breaker).catch(() => undefined);
    if (info && Date.now() - info.mtimeMs > BREAK_STALE_MS) {
      await rm(breaker, { force: true }).catch(() => {});
    }
    return undefined;
  }
  try {
    return await fn();
  } finally {
    // One left behind is deleted once stale; failing here must not undo what `fn` did.
    await rm(breaker, { force: true }).catch(() => {});
  }
}

async function tryCreate(path: string, token: string): Promise<boolean> {
  let handle;
  try {
    handle = await open(path, "wx", 0o600);
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if (code === "EEXIST") return false;
    // On Windows, a lock file being deleted is "delete pending" and opens with EPERM or
    // EACCES instead of EEXIST: retry until it is gone.
    if (process.platform === "win32" && (code === "EPERM" || code === "EACCES")) return false;
    throw err;
  }
  try {
    await handle.writeFile(token);
    await handle.close();
  } catch (err) {
    await handle.close().catch(() => {});
    await rm(path, { force: true }).catch(() => {});
    throw err;
  }
  return true;
}

async function isStale(path: string, holder: string): Promise<boolean> {
  const info = await stat(path).catch(() => undefined);
  if (!info) return false;
  const age = Date.now() - info.mtimeMs;
  // Locks are held for milliseconds, and pids are reused (after a reboot, say).
  if (age > OLD_LOCK_STALE_MS) return true;
  const match = HOLDER.exec(holder.trim());
  const pid = match ? Number(match[1]) : 0;
  if (pid >= 1 && pid <= MAX_PID) {
    try {
      process.kill(pid, 0);
      return false;
    } catch (err) {
      // EPERM: the process exists, it just isn't ours to signal.
      return (err as NodeJS.ErrnoException).code === "ESRCH";
    }
  }
  // Not a pid (empty, garbled, 0, too large): see EMPTY_LOCK_STALE_MS.
  return age > EMPTY_LOCK_STALE_MS;
}
