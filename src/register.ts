import * as clack from "@clack/prompts";
import { setApiKey } from "./config";
import { isTTY } from "./ui";
import pkg from "../package.json";

interface RegisterOptions {
  email?: string;
  name?: string;
}

async function promptIfMissing(
  value: string | undefined,
  label: string,
  flag: string,
  validate: (v: string | undefined) => string | undefined
): Promise<string> {
  if (value) return value;
  if (!isTTY()) {
    console.error(`tinify: ${flag} is required in non-interactive mode`);
    process.exit(1);
  }
  const result = await clack.text({ message: `${label}:`, validate });
  if (clack.isCancel(result)) process.exit(0);
  return result as string;
}

export async function register(options: RegisterOptions): Promise<void> {
  const email = await promptIfMissing(
    options.email,
    "Email address",
    "--email",
    (v) => (!v || !v.includes("@") ? "Please enter a valid email" : undefined)
  );
  const name = await promptIfMissing(
    options.name,
    "Name",
    "--name",
    (v) => (!v ? "Please enter a name" : undefined)
  );

  const response = await fetch("https://api.tinify.com/keys", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Plugin": `tinify-cli/${pkg.version}`,
    },
    body: JSON.stringify({ email, name }),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({ message: response.statusText })) as { message?: string; error?: string };
    console.error(`tinify: registration failed: ${err.message || err.error || response.statusText}`);
    process.exit(1);
  }

  const data = await response.json() as { key: string };
  await setApiKey(data.key);

  if (isTTY()) {
    clack.log.success("API key saved. You're ready to compress images!");
  } else {
    console.log(JSON.stringify({ key: data.key }));
  }
}
