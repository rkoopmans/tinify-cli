export interface Settings {
  /** How long a call waits for its job before answering "still running", in ms. */
  waitMs: number;
  /** The deadline of each image, in ms. */
  imageTimeoutMs: number;
}

/** The longest delay setTimeout honours; a longer one fires after 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;

function seconds(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback * 1000;
  const value = Number(raw);
  if (Number.isFinite(value) && value > 0 && value * 1000 <= MAX_TIMER_MS) return value * 1000;
  process.stderr.write(
    `tinify-mcp: ignoring ${name}=${raw}: it must be a number of seconds above 0 and at most ${Math.floor(MAX_TIMER_MS / 1000)}; using ${fallback}\n`,
  );
  return fallback * 1000;
}

/** Reads the timing settings from the environment. */
export function settings(env: NodeJS.ProcessEnv = process.env): Settings {
  return {
    waitMs: seconds(env, "TINIFY_MCP_WAIT_SECONDS", 40),
    imageTimeoutMs: seconds(env, "TINIFY_MCP_IMAGE_TIMEOUT_SECONDS", 600),
  };
}
