import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { KeySource } from "@tinify/core/config";

import { fromCoreError } from "./errors";
import { errorResult } from "./results";

export interface AccountReport {
  /** null: couldn't check. */
  key_works: boolean | null;
  key_source: "TINIFY_API_KEY" | "~/.config/tinify/config.json";
  compressions_this_month: number | null;
  monthly_limit_reached: boolean;
  message: string;
}

export interface AccountDeps {
  fetch: typeof fetch;
  /** TINIFY_API_ENDPOINT or https://api.tinify.com */
  endpoint: string;
  /** TinifyMCP/<version> */
  userAgent: string;
  findKey: () => Promise<{ key: string; source: KeySource }>;
  /** Deadline for the request; default 30 seconds. */
  timeoutMs?: number;
}

const KEY_SOURCES: Record<KeySource, AccountReport["key_source"]> = {
  env: "TINIFY_API_KEY",
  config: "~/.config/tinify/config.json",
};

function report(r: AccountReport): CallToolResult {
  return {
    content: [{ type: "text", text: r.message }],
    structuredContent: { ...r },
  };
}

/**
 * Checks the key with a request of its own (`POST /shrink` with no body, which Tinify
 * answers 400 for a good key, without using a credit). It never touches the `tinify`
 * client, so it neither waits for a job nor changes the key a job is using.
 */
export async function checkAccount(deps: AccountDeps): Promise<CallToolResult> {
  let found: Awaited<ReturnType<AccountDeps["findKey"]>>;
  try {
    found = await deps.findKey();
  } catch (err) {
    const toolError = fromCoreError(err);
    return errorResult(toolError ?? err);
  }
  const { key, source } = found;
  const base = { key_source: KEY_SOURCES[source] };

  let response: Response;
  try {
    response = await deps.fetch(`${deps.endpoint.replace(/\/$/, "")}/shrink`, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`api:${key}`).toString("base64")}`,
        "user-agent": deps.userAgent,
      },
      signal: AbortSignal.timeout(deps.timeoutMs ?? 30_000),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return report({
      ...base,
      key_works: null,
      compressions_this_month: null,
      monthly_limit_reached: false,
      message: `Couldn't check the key: ${reason}. Try again in a moment.`,
    });
  }

  const header = response.headers.get("compression-count");
  const parsed = header === null || header.trim() === "" ? Number.NaN : Number(header);
  const compressions = Number.isFinite(parsed) ? parsed : null;
  const used = compressions === null ? "" : ` ${compressions} compressions used this month.`;
  const status = response.status;

  if (status === 401) {
    return report({
      ...base,
      key_works: false,
      compressions_this_month: compressions,
      monthly_limit_reached: false,
      message:
        "Tinify rejected the API key. Get a key at https://tinypng.com/developers and set it as TINIFY_API_KEY in the app's server config.",
    });
  }
  if (status === 429) {
    return report({
      ...base,
      key_works: true,
      compressions_this_month: compressions,
      monthly_limit_reached: true,
      message: `The key works, but the monthly limit is reached.${used} Compressions resume next month, or upgrade the plan at https://tinypng.com/dashboard/api.`,
    });
  }
  if (status === 400 || (status >= 200 && status < 300)) {
    return report({
      ...base,
      key_works: true,
      compressions_this_month: compressions,
      monthly_limit_reached: false,
      message: `The key works.${used}`,
    });
  }
  return report({
    ...base,
    key_works: null,
    compressions_this_month: compressions,
    monthly_limit_reached: false,
    message: `Couldn't check the key: Tinify answered with status ${status}. Try again in a moment.`,
  });
}
