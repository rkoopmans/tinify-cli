import * as clack from "@clack/prompts";

import pkg from "../package.json";
import { configFile, setApiKey } from "./config";
import { CliError } from "./errors";
import { isTTY } from "./ui";

const TIMEOUT_MS = 30_000;

interface RegisterOptions {
  email?: string;
  name?: string;
}

async function promptIfMissing(
  value: string | undefined,
  label: string,
  flag: string,
  validate: (v: string | undefined) => string | undefined,
): Promise<string> {
  if (value) return value;
  if (!isTTY()) throw new CliError(`${flag} is required in non-interactive mode`);
  const result = await clack.text({ message: `${label}:`, validate });
  if (clack.isCancel(result)) throw new CliError("registration cancelled", 0);
  return result;
}

export async function register(
  options: RegisterOptions,
  saveKey: (key: string) => Promise<void> = setApiKey,
): Promise<void> {
  const email = await promptIfMissing(options.email, "Email address", "--email", (v) =>
    !v?.includes("@") ? "Please enter a valid email" : undefined,
  );
  const name = await promptIfMissing(options.name, "Name", "--name", (v) =>
    !v ? "Please enter a name" : undefined,
  );

  let response: Response;
  try {
    response = await fetch("https://api.tinify.com/keys", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Plugin": `tinify-cli/${pkg.version}`,
      },
      body: JSON.stringify({ email, name }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new CliError(`registration failed: could not reach Tinify (${(err as Error).message})`);
  }

  if (!response.ok) {
    const err = (await response.json().catch(() => ({}))) as { message?: string; error?: string };
    throw new CliError(`registration failed: ${err.message || err.error || response.statusText}`);
  }

  const data = (await response.json().catch(() => ({}))) as { key?: unknown };
  if (typeof data.key !== "string" || data.key === "") {
    throw new CliError("registration failed: Tinify's response did not contain a key");
  }
  await saveKey(data.key);

  if (isTTY()) {
    clack.log.success("API key saved. You're ready to compress images!");
  } else {
    // The key itself is not printed: stdout often ends up in CI logs.
    console.log(JSON.stringify({ status: "saved", configFile: configFile() }));
  }
}
