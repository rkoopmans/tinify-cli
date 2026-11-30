import { randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { access, chmod, chown, mkdir, open, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { FolderNotWritableError, OutputExistsError, PartialWriteError } from "./errors";

/*
 * Images are written in place (writeInPlace) or created new (writeNew), never
 * replaced, and every write is fsynced. Only files that must never be seen half
 * written, such as the config, go through writeFileAtomic's temp file and rename.
 */

/**
 * Overwrites the existing file `path` with `data`, keeping its inode, permissions,
 * owner and hard links; writes through a symlink. An error from opening propagates
 * unchanged (the file is untouched); any later one is a PartialWriteError, as the
 * file may be damaged.
 */
export async function writeInPlace(path: string, data: Uint8Array): Promise<void> {
  const handle = await open(path, "r+");
  try {
    // Writes from offset 0 without shortening the file: truncate cuts the old tail.
    await handle.writeFile(data);
    await handle.truncate(data.length);
    await handle.sync();
  } catch (err) {
    throw new PartialWriteError(err as Error);
  } finally {
    await handle.close();
  }
}

/**
 * Creates `path` with `data`, failing with OutputExistsError if it exists. If the
 * write fails, the partial file is removed.
 */
export async function writeNew(path: string, data: Uint8Array): Promise<void> {
  let handle;
  try {
    handle = await open(path, "wx");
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
    await rm(path, { force: true });
    throw err;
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
 * Like a plain writeFile, overwriting keeps the existing file's permissions, owner
 * and group, writes through a symlink, and fails on a file this process may not
 * write. `mode`, if given, sets the permissions instead. If the owner or group can't
 * be kept, the file is written anyway and `warn` says so.
 *
 * Unlike a plain write, the folder must let this process add the temp file, and the
 * file's ACLs and extended attributes are not carried over: Node can't read them.
 */
export async function writeFileAtomic(
  path: string,
  data: string | Uint8Array,
  options: { mode?: number; warn?: (message: string) => void } = {},
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const target = await realpath(path).catch(() => path);
  const existing = await stat(target).catch(() => undefined);
  await checkWritable(target);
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
    if (existing) await keepOwnership(tmp, existing, target, options.warn);
    await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

/**
 * Throws if writeFileAtomic would fail to write `path`: with the errno code if the
 * file exists and this process may not write to it, or a FolderNotWritableError if
 * its folder won't take the temp file. A missing file or folder is fine: it can be
 * created.
 */
export async function checkWritable(path: string): Promise<void> {
  const target = await realpath(path).catch(() => path);
  await checkFileWritable(target);
  const folder = dirname(target);
  const folderCode = await accessError(folder, constants.W_OK | constants.X_OK);
  if (folderCode) throw new FolderNotWritableError(folder, folderCode);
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

/**
 * The temp file belongs to whoever runs tinify, in the folder's group. Gives it the
 * original's owner and group, so replacing a file can't take away access that other
 * users had, such as a web server's group. Only root may give a file to another user,
 * so otherwise the group alone is kept where possible, and `warn` says what changed.
 */
async function keepOwnership(
  tmp: string,
  original: Stats,
  target: string,
  warn?: (message: string) => void,
): Promise<void> {
  const written = await stat(tmp);
  if (written.uid === original.uid && written.gid === original.gid) return;
  const error = await tryChown(tmp, original.uid, original.gid);
  if (!error) return;
  const keptGroup =
    written.gid === original.gid || !(await tryChown(tmp, written.uid, original.gid));
  const gid = keptGroup ? original.gid : written.gid;
  warn?.(
    `couldn't keep the owner and group of ${target} (${error}): it now belongs to ` +
      `${written.uid}:${gid} instead of ${original.uid}:${original.gid}`,
  );
}

/** chown, returning the errno code it fails with instead of throwing. */
async function tryChown(path: string, uid: number, gid: number): Promise<string | undefined> {
  try {
    await chown(path, uid, gid);
    return undefined;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code ?? (err as Error).message;
  }
}
