import { randomUUID } from "node:crypto";
import { constants, writeSync } from "node:fs";
import { access, chmod, lstat, mkdir, open, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import {
  FolderNotWritableError,
  InputReplacedError,
  OutputExistsError,
  PartialWriteError,
} from "./errors";

/*
 * Images are written in place (writeInPlace) or created new (writeNew), never
 * replaced, and every write is fsynced. Only files that must never be seen half
 * written, such as the config, go through writeFileAtomic's temp file and rename.
 */

/**
 * Overwrites the existing file `path` with `data`, keeping its inode, permissions,
 * owner and hard links; writes through a symlink. Only if the file opened is still
 * the `expected` one (the path may have been repointed or replaced since the upload
 * began): otherwise nothing is written and it is an InputReplacedError. An error from
 * opening propagates unchanged (the file is untouched); any later one is a
 * PartialWriteError, as the file may be damaged.
 */
export async function writeInPlace(
  path: string,
  data: Uint8Array,
  expected: { dev: number; ino: number },
): Promise<void> {
  const handle = await open(path, "r+");
  try {
    const actual = await handle.stat();
    if (actual.dev !== expected.dev || actual.ino !== expected.ino) {
      await handle.close().catch(() => {});
      throw new InputReplacedError(path);
    }
  } catch (err) {
    if (err instanceof InputReplacedError) throw err;
    await handle.close().catch(() => {});
    throw err;
  }
  try {
    // Writes from offset 0 without shortening the file: truncate cuts the old tail.
    await handle.writeFile(data);
    await handle.truncate(data.length);
    await handle.sync();
  } catch (err) {
    // A failing close must not hide the damage notice.
    await handle.close().catch(() => {});
    throw new PartialWriteError(err as Error);
  }
  await handle.close();
}

/**
 * Creates `path` with `data`, failing with OutputExistsError if it exists. If the
 * write fails, the partial file is removed, unless `path` no longer leads to the file
 * created here: another process's file is never removed.
 */
export async function writeNew(path: string, data: Uint8Array): Promise<void> {
  let handle;
  try {
    handle = await open(path, "wx");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new OutputExistsError(path);
    throw err;
  }
  let created: { dev: number; ino: number } | undefined;
  try {
    created = await handle.stat();
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
  } catch (err) {
    await handle.close().catch(() => {});
    await removeIfStill(path, created);
    throw err;
  }
}

/** Removes `path` only if it still refers to `file`; any error is ignored. */
async function removeIfStill(path: string, file: { dev: number; ino: number } | undefined) {
  if (!file) return;
  try {
    const now = await lstat(path);
    if (now.dev === file.dev && now.ino === file.ino) await rm(path, { force: true });
  } catch {
    // Gone already, or not ours to judge: leave it.
  }
}

/** Throws with the errno code if `path` exists and this process may not write to it. */
export async function checkFileWritable(path: string): Promise<void> {
  const code = await accessError(path, constants.W_OK);
  if (code) throw Object.assign(new Error(`${path} is not writable (${code})`), { code });
}

/**
 * Throws if `dir` exists but isn't a folder (ENOTDIR) or won't let this process add
 * files (FolderNotWritableError). A missing folder is fine: it can be created.
 */
export async function checkFolderWritable(dir: string): Promise<void> {
  const info = await stat(dir).catch(() => undefined);
  if (!info) return;
  if (!info.isDirectory()) {
    throw Object.assign(new Error(`${dir} is not a folder`), { code: "ENOTDIR" });
  }
  const code = await accessError(dir, constants.W_OK | constants.X_OK);
  if (code) throw new FolderNotWritableError(dir, code);
}

/**
 * Writes `data` to a temp file next to `path`, then renames it into place, so an
 * interrupted write never leaves a truncated file where the original was.
 *
 * Like a plain writeFile, overwriting keeps the existing file's permissions, writes
 * through a symlink, and fails on a file this process may not write. `mode`, if given, sets the permissions instead.
 *
 * Unlike a plain write, the folder must let this process add the temp file, and the
 * file's owner, group, ACLs and extended attributes are not carried over.
 */
export async function writeFileAtomic(
  path: string,
  data: string | Uint8Array,
  options: { mode?: number } = {},
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const target = await realpath(path).catch(() => path);
  const existing = await stat(target).catch(() => undefined);
  await checkFileWritable(target);
  await checkFolderWritable(dirname(target));
  const mode = options.mode ?? (existing ? existing.mode & 0o777 : undefined);
  const tmp = join(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`);

  try {
    const handle = await open(tmp, "w", mode);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    // writeFile's mode is masked by the umask; chmod sets it exactly.
    if (mode !== undefined) await chmod(tmp, mode);
    await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

/** Waited on, never woken: a way to sleep without leaving the thread. */
const PAUSE = new Int32Array(new SharedArrayBuffer(4));

/**
 * Writes all of `text` to `fd` before returning, so nothing is left to lose when the
 * process exits or kills itself right after. console.log can't promise that: piped, Bun
 * drops what didn't fit in the pipe. stdout may be a non-blocking pipe, which refuses a
 * write while full (EAGAIN): this waits a moment for the reader and tries again. Any
 * other error (a closed terminal, a reader that went away) stops writing, as console.log
 * does: the output is lost either way.
 */
export function writeAllSync(fd: number, text: string): void {
  const data = Buffer.from(text);
  let written = 0;
  while (written < data.length) {
    try {
      written += writeSync(fd, data, written);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EAGAIN") return;
      Atomics.wait(PAUSE, 0, 0, 1);
    }
  }
}

/** The errno code access() refuses `path` with, or undefined if allowed or missing. */
async function accessError(path: string, mode: number): Promise<string | undefined> {
  try {
    await access(path, mode);
    return undefined;
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    return code === "ENOENT" ? undefined : code;
  }
}
