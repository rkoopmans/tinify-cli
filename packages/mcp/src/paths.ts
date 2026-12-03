import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

import { ToolError } from "./errors";

/**
 * A full path from a tool argument. `~` and `~/x` (on Windows also `~\x`) expand under
 * `home`. Anything else that isn't absolute is refused: the server's working folder
 * means nothing to the person asking.
 */
export function fullPath(value: string, param: string, home = homedir()): string {
  const homeRelative =
    value === "~" ||
    value.startsWith("~/") ||
    (process.platform === "win32" && value.startsWith("~\\"));
  if (homeRelative) return resolve(home, value.slice(2));
  if (isAbsolute(value)) return resolve(value);
  throw new ToolError("relative-path", `${param} must be a full path, got: ${value}`);
}
