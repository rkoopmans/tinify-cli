import { randomBytes, randomUUID } from "node:crypto";
import { constants, writeSync } from "node:fs";
import {
  access,
  chmod,
  link,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { FolderNotWritableError, OutputExistsError, PartialWriteError } from "./errors";

/*
 * Images are written in place (writeInPlace, or through openInPlace's file) or created
 * new (writeNew, or whole through a temp file with writeNewWhole), and every write is
 * fsynced. No existing file is replaced by a rename: only the config file is, through
 * writeFileAtomic.
 */

/**
 * Overwrites the existing file `path` with `data`, keeping its inode, permissions,
 * owner and hard links; writes through a symlink. An error from opening propagates
 * unchanged (the file is untouched); any later one is a PartialWriteError, as the file
 * may be damaged.
 */
export async function writeInPlace(path: string, data: Uint8Array): Promise<void> {
  const handle = await open(path, "r+");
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

/** An existing file opened once by openInPlace, to be checked and then replaced. */
export interface InPlaceFile {
  /** The whole file, read from its start. */
  read(): Promise<Buffer>;
  /**
   * Like writeInPlace, through this open file: whatever its path leads to by now, the
   * file read is the file written. Any error is a PartialWriteError.
   */
  replace(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

/**
 * Opens the existing file `path` for reading and then replacing, so that what is checked
 * is what is written, with nothing resolving the path in between. A symlink as `path`'s
 * last part is refused (ELOOP; EMLINK on some BSDs) where the platform allows it
 * (O_NOFOLLOW, which Windows lacks). Like writeInPlace, the file keeps its inode,
 * permissions, owner and hard links. An error from opening propagates unchanged.
 */
export async function openInPlace(path: string): Promise<InPlaceFile> {
  const handle = await open(path, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0));
  return {
    // Opened just now, and nothing read or written yet: readFile starts at offset 0.
    read: () => handle.readFile(),
    async replace(data) {
      try {
        // At explicit offsets: after the read, the file position is at its end.
        let written = 0;
        while (written < data.length) {
          const { bytesWritten } = await handle.write(
            data,
            written,
            data.length - written,
            written,
          );
          written += bytesWritten;
        }
        await handle.truncate(data.length);
        await handle.sync();
      } catch (err) {
        throw new PartialWriteError(err as Error);
      }
    },
    close: () => handle.close(),
  };
}

/**
 * Creates `path` with `data`, failing with OutputExistsError if it exists. If the
 * write fails, the partial file is removed. `mode` is the new file's permission bits
 * (the umask still applies).
 */
export async function writeNew(path: string, data: Uint8Array, mode?: number): Promise<void> {
  let handle;
  try {
    handle = await open(path, "wx", mode);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new OutputExistsError(path);
    throw err;
  }
  try {
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
  } catch (err) {
    await handle.close().catch(() => {});
    await rm(path, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Like writeNew, but the file appears whole or not at all: a process killed mid-write
 * leaves at most a hidden temp file, never a broken `path`. Writes and fsyncs a temp
 * file in the same folder, then hard-links it to `path` (which fails if `path` exists:
 * OutputExistsError) and deletes the temp file. The temp file is removed on every
 * failure.
 *
 * If `link` fails for any other reason, the file system may not have hard links (FAT
 * and exFAT give EPERM, ENOTSUP, EOPNOTSUPP or EISDIR; some FUSE file systems ENOSYS).
 * Then the temp file is renamed to `path` instead, still whole. A rename replaces what
 * is there, so it happens only once `path` is found missing (lstat), else
 * OutputExistsError. Another writer creating `path` between that check and the rename
 * would have its file replaced: that window, two system calls wide, is accepted. Only a
 * rename that fails too falls back to writeNew, which reproduces genuine errors (EACCES,
 * ENOSPC) by itself.
 *
 * The temp file's name doesn't contain `path`'s: a name near the 255 bytes most file
 * systems allow would be too long with more added to it.
 */
export async function writeNewWhole(path: string, data: Uint8Array, mode?: number): Promise<void> {
  const tmp = join(dirname(path), `.tinify-${randomBytes(8).toString("hex")}.tmp`);
  try {
    const handle = await open(tmp, "wx", mode);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } catch (err) {
      await handle.close().catch(() => {});
      throw err;
    }
    await handle.close();
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  try {
    await link(tmp, path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") return renameNew(tmp, path, data, mode);
    await rm(tmp, { force: true }).catch(() => {});
    throw new OutputExistsError(path);
  }
  // The file is whole under its final name; a temp file that can't be deleted (antivirus
  // holding it, say) must not fail the call.
  await rm(tmp, { force: true }).catch(() => {});
}

/** writeNewWhole without hard links: renames the whole temp file `tmp` to a missing `path`. */
async function renameNew(
  tmp: string,
  path: string,
  data: Uint8Array,
  mode: number | undefined,
): Promise<void> {
  try {
    const existing = await lstat(path).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return undefined;
      throw err;
    });
    if (existing) throw new OutputExistsError(path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  try {
    await rename(tmp, path);
  } catch {
    await rm(tmp, { force: true }).catch(() => {});
    return writeNew(path, data, mode);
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
 * For the config file only; images go through writeInPlace and writeNew. Writes
 * `data` to a temp file next to `path`, then renames it into place, so an interrupted
 * write never leaves a truncated file where the original was.
 *
 * Like a plain writeFile, overwriting keeps the existing file's permissions, writes
 * through a symlink, and fails on a file this process may not write. `mode`, if
 * given, sets the permissions instead.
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

/**
 * Writes all of `text` to `fd` before resolving, so nothing is left to lose when the
 * process exits or kills itself right after. console.log can't promise that: piped, Bun
 * drops what didn't fit in the pipe. Each write is synchronous; stdout may be a
 * non-blocking pipe, which refuses a write while full (EAGAIN): then this waits a
 * moment for the reader, on a timer so that signal listeners can run meanwhile, and
 * tries again, until `stop` is aborted: then it gives up, leaving the rest unwritten.
 * A reader that went away (EPIPE, or EOF on Windows, where libuv reports a closed pipe
 * that way) ends the writing quietly: no one is left to read the rest. Any other error,
 * such as a full disk, rejects: the output is incomplete.
 */
export async function writeAll(fd: number, text: string, stop?: AbortSignal): Promise<void> {
  const data = Buffer.from(text);
  let written = 0;
  while (written < data.length) {
    if (stop?.aborted) return;
    try {
      written += writeSync(fd, data, written);
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (code === "EPIPE" || code === "EOF") return;
      if (code !== "EAGAIN") throw err;
      await sleep(1);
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
