import { homedir } from "os";
import { join } from "path";
import { mkdir, readFile, writeFile } from "fs/promises";

const CONFIG_DIR = join(homedir(), ".config", "tinify");
const CONFIG_FILE = join(CONFIG_DIR, "config.json");

export async function getApiKey(): Promise<string> {
  const envKey = process.env.TINIFY_API_KEY;
  if (envKey) return envKey;

  try {
    const raw = await readFile(CONFIG_FILE, "utf-8");
    const config = JSON.parse(raw);
    if (config.api_key) return config.api_key;
  } catch {}

  console.error(
    `No API key found. Set one of:\n` +
      `  export TINIFY_API_KEY=<key>\n` +
      `  tinify config --key=<key>\n\n` +
      `Get a key: https://tinypng.com/developers`
  );
  process.exit(1);
}

export async function setApiKey(key: string): Promise<void> {
  await mkdir(CONFIG_DIR, { recursive: true });
  await writeFile(CONFIG_FILE, JSON.stringify({ api_key: key }, null, 2) + "\n");
}
