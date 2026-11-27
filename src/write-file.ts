import { randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import {
  access,
  chmod,
  chown,
  mkdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/**
 * Writes `data` to a temp file next to `path`, then renames it into place, so an
 * interrupted write never leaves a truncated file where the original was.
 *
 * Like a plain writeFile, overwriting keeps the existing file's permissions, owner
 * and group, writes through a symlink, and fails on a file this process may not
 * write: rename itself only needs the folder to be writable. `mode`, if given, sets
 * the permissions instead. If the owner and group can't be kept, the original is
 * left untouched.
 */
export async function writeFileAtomic(
  path: string,
  data: string | Uint8Array,
  options: { mode?: number } = {},
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const target = await realpath(path).catch(() => path);
  const existing = await stat(target).catch(() => undefined);
  if (existing) await checkWritable(target);
  const mode = options.mode ?? (existing ? existing.mode & 0o777 : undefined);
  const tmp = join(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`);

  try {
    await writeFile(tmp, data, mode === undefined ? {} : { mode });
    // writeFile's mode is masked by the umask; chmod sets it exactly.
    if (mode !== undefined) await chmod(tmp, mode);
    if (existing) await keepOwnership(tmp, existing, target);
    await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

/**
 * Throws, with the errno code, if `path` exists and this process may not write to it,
 * as a plain write would fail. A missing file is fine: it can be created.
 */
export async function checkWritable(path: string): Promise<void> {
  try {
    await access(path, constants.W_OK);
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if (code === "ENOENT") return;
    throw Object.assign(new Error(`${path} is not writable (${code})`), { code });
  }
}

/**
 * The temp file belongs to whoever runs tinify, in the folder's group. Gives it the
 * original's owner and group, so replacing a file can't take away access that other
 * users had, such as a web server's group.
 */
async function keepOwnership(tmp: string, original: Stats, target: string): Promise<void> {
  const written = await stat(tmp);
  if (written.uid === original.uid && written.gid === original.gid) return;
  try {
    await chown(tmp, original.uid, original.gid);
  } catch (err) {
    const { code, message } = err as NodeJS.ErrnoException;
    throw Object.assign(
      new Error(
        `can't keep the owner and group of ${target} (${original.uid}:${original.gid}): ` +
          `${message}. It was left unchanged`,
      ),
      { code },
    );
  }
}
