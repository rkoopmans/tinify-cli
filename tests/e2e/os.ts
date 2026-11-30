/** Which OS the e2e tests run on, and what they may do there. */
export type Os = "linux" | "darwin" | "win32";
export const OS = process.platform as Os;
export { IS_ROOT, IS_WINDOWS } from "../helpers";
