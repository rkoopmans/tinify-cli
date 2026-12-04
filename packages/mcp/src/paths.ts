import { homedir } from "node:os";
import { posix, win32 } from "node:path";

import { ToolError } from "./errors";

/** Windows full paths: a drive letter (`C:\x`, `C:/x`) or a UNC root (`\\server\share`). */
const WINDOWS_FULL = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/]+[^\\/]+)/;

/**
 * A full path from a tool argument. `~` and `~/x` (on Windows also `~\x`) expand under
 * `home`. Anything else that isn't a full path is refused: the server's working folder
 * and current drive mean nothing to the person asking. On Windows a path needs a drive
 * letter or a UNC root; `\photos` and `/c/Users/u` are refused. `platform` is for tests.
 */
export function fullPath(
  value: string,
  param: string,
  home = homedir(),
  platform: NodeJS.Platform = process.platform,
): string {
  const windows = platform === "win32";
  const path = windows ? win32 : posix;
  if (value === "~" || value.startsWith("~/") || (windows && value.startsWith("~\\"))) {
    return path.resolve(home, value.slice(2));
  }
  if (windows ? WINDOWS_FULL.test(value) : path.isAbsolute(value)) return path.resolve(value);
  throw new ToolError("relative-path", `${param} must be a full path, got: ${value}`);
}
