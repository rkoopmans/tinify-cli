import { homedir } from "os";
import { join } from "path";
import { mkdir, readFile, writeFile } from "fs/promises";

function configDir() {
  return join(homedir(), ".config", "tinify");
}

function configFile() {
  return join(configDir(), "config.json");
}

export async function getApiKey(): Promise<string> {
  const envKey = process.env.TINIFY_API_KEY;
  if (envKey) return envKey;

  try {
    const raw = await readFile(configFile(), "utf-8");
    const config = JSON.parse(raw);
    if (config.api_key) return config.api_key;
  } catch {}

  console.error(
    `tinify: no API key found. Set one of:\n` +
      `  export TINIFY_API_KEY=<key>\n` +
      `  tinify config --key=<key>\n\n` +
      `Get a key: https://tinypng.com/developers`
  );
  process.exit(1);
}

export async function setApiKey(key: string): Promise<void> {
  const dir = configDir();
  await mkdir(dir, { recursive: true });
  await writeFile(configFile(), JSON.stringify({ api_key: key }, null, 2) + "\n");
}
