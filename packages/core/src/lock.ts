import { createHash } from "node:crypto";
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

/**
 * Locks between processes, by key (for example an original's real path). Locking
 * creates `<dir>/<sha256(key)>.lock` exclusively, holding this process's pid, and
 * returns a function that releases the lock by deleting the file.
 *
 * While another process holds the lock, this retries every 25 ms and gives up with an
 * Error after 30 s. A lock whose process is gone is taken over. A process that exists
 * but isn't ours to signal (EPERM) still holds its lock.
 */
export function lockFiles(
  dir: string,
  { retryMs = 25, giveUpMs = 30_000 }: LockTimings = {},
): (key: string) => Promise<() => Promise<void>> {
  return async (key) => {
    const path = join(dir, `${createHash("sha256").update(key).digest("hex")}.lock`);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const deadline = Date.now() + giveUpMs;
    let justReleased = false;
    for (;;) {
      if (await tryCreate(path)) return () => rm(path, { force: true });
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
        // Delete only if it still holds what we read. Two processes taking over the
        // same stale lock at once can still race: one may delete the other's fresh
        // lock between this check and the rm. Accepted; the window is tiny.
        if ((await readFile(path, "utf-8").catch(() => undefined)) === holder) {
          await rm(path, { force: true });
        }
        justReleased = false;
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

async function tryCreate(path: string): Promise<boolean> {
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
    await handle.writeFile(String(process.pid));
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
  const text = holder.trim();
  const pid = /^\d+$/.test(text) ? Number(text) : 0;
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
