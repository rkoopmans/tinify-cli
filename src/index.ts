#!/usr/bin/env bun

import tinify from "tinify";
import { getApiKey, setApiKey } from "./config";
import { resolveFiles } from "./files";
import { compressFiles, type CompressOptions, type ResizeOptions } from "./compress";
import { createUI, isTTY } from "./ui";
import { register } from "./register";
import { REGISTER_ENABLED } from "./build-flags";
import { mkdirSync } from "fs";
import pkg from "../package.json";

const HELP = `tinify — Compress images using the Tinify API

Usage:
  tinify <files...>                Compress images in place
  tinify <directory>               Compress all images in a directory
  tinify <files> --convert=<fmt>   Convert image format

Formats:
  best   Smallest format (auto-detected)
  webp   WebP
  avif   AVIF
  jpeg   JPEG

Resize:
  --resize=WxH        Resize to fit within dimensions
  --resize=Wx          Scale to width
  --resize=xH          Scale to height
  --method=<method>   Resize method: fit (default), cover, scale, thumb

Options:
  --convert=<fmt>   Convert to format (see above)
  --output=<path>   Output directory or s3://bucket/path
  --dry-run         Show what would be done without calling the API
  --json            Force JSON output (default in non-TTY)
  --no-progress     Disable progress bar
  --verbose, -v     Show detailed output
  --version, -V     Show version
  --help            Show this help

S3 Upload:
  tinify <files> --output=s3://bucket/path/
  Requires AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY env vars.
  Optional: AWS_REGION (defaults to us-east-1)
${REGISTER_ENABLED ? `
Register:
  tinify register                                Register interactively
  tinify register --email=<email> --name=<name>  Register non-interactively
` : ""}
Config:
  export TINIFY_API_KEY=<key>
  tinify config --key=<key>
  Get a key: https://tinypng.com/developers
`;

const VALID_FORMATS = new Set(["best", "webp", "avif", "jpeg"]);
const VALID_METHODS = new Set(["fit", "cover", "scale", "thumb"]);

export function parseResize(value: string): { width?: number; height?: number } {
  const match = value.match(/^(\d*)x(\d*)$/);
  if (!match || (!match[1] && !match[2])) {
    console.error(`tinify: invalid resize format: ${value}. Use WxH, Wx, or xH.`);
    process.exit(1);
  }
  const result: { width?: number; height?: number } = {};
  if (match[1]) result.width = parseInt(match[1], 10);
  if (match[2]) result.height = parseInt(match[2], 10);
  return result;
}

export function buildResizeOptions(
  resizeArg: string,
  methodArg: string | undefined
): ResizeOptions {
  const dims = parseResize(resizeArg);
  const method: ResizeOptions["method"] = methodArg
    ? (methodArg as ResizeOptions["method"])
    : dims.width && dims.height
      ? "fit"
      : "scale";
  return { method, ...dims };
}

export function parseArgs(argv: string[]) {
  const args = argv.slice(2);
  const positional: string[] = [];
  let convert: string | undefined;
  let output: string | undefined;
  let help = false;
  let version = false;
  let json = false;
  let noProgress = false;
  let dryRun = false;
  let verbose = false;
  let configKey: string | undefined;
  let isConfig = false;
  let isRegister = false;
  let email: string | undefined;
  let name: string | undefined;
  let resize: string | undefined;
  let method: string | undefined;

  for (const arg of args) {
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--version" || arg === "-V") {
      version = true;
    } else if (arg.startsWith("--convert=")) {
      convert = arg.slice("--convert=".length);
    } else if (arg.startsWith("--output=")) {
      output = arg.slice("--output=".length);
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--no-progress") {
      noProgress = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--verbose" || arg === "-v") {
      verbose = true;
    } else if (arg.startsWith("--resize=")) {
      resize = arg.slice("--resize=".length);
    } else if (arg.startsWith("--method=")) {
      method = arg.slice("--method=".length);
    } else if (arg === "config") {
      isConfig = true;
    } else if (arg.startsWith("--key=")) {
      configKey = arg.slice("--key=".length);
    } else if (arg === "register") {
      isRegister = true;
    } else if (arg.startsWith("--email=")) {
      email = arg.slice("--email=".length);
    } else if (arg.startsWith("--name=")) {
      name = arg.slice("--name=".length);
    } else if (!arg.startsWith("-")) {
      positional.push(arg);
    } else {
      console.error(`tinify: unknown option: ${arg}`);
      process.exit(1);
    }
  }

  return { positional, convert, output, json, noProgress, dryRun, verbose, help, version, isConfig, configKey, isRegister, email, name, resize, method };
}

export interface Deps {
  getApiKey: typeof getApiKey;
  setApiKey: typeof setApiKey;
  resolveFiles: typeof resolveFiles;
  compressFiles: typeof compressFiles;
  register: typeof register;
  createUI: typeof createUI;
  mkdirSync: typeof mkdirSync;
  setTinifyKey: (key: string) => void;
  registerEnabled: boolean;
  isTTY: () => boolean;
}

const defaultDeps: Deps = {
  getApiKey,
  setApiKey,
  resolveFiles,
  compressFiles,
  register,
  createUI,
  mkdirSync,
  setTinifyKey: (key) => { tinify.key = key; },
  registerEnabled: REGISTER_ENABLED,
  isTTY,
};

export async function run(argv: string[], deps: Deps = defaultDeps): Promise<void> {
  const { positional, convert, output, json, noProgress, dryRun, verbose, help, version, isConfig, configKey, isRegister, email, name, resize, method } = parseArgs(argv);

  if (version) {
    console.log(pkg.version);
    process.exit(0);
  }

  if (help) {
    console.log(HELP);
    process.exit(0);
  }

  if (isRegister) {
    if (!deps.registerEnabled) {
      console.error("tinify: registration not yet available. Get a key at: https://tinypng.com/developers");
      process.exit(1);
    }
    await deps.register({ email, name });
    return;
  }

  if (positional.length === 0 && !isConfig) {
    console.error("Usage: tinify <files...> [options]");
    process.exit(1);
  }

  if (isConfig) {
    if (!configKey) {
      console.error("tinify: usage: tinify config --key=<api_key>");
      process.exit(1);
    }
    await deps.setApiKey(configKey);
    console.log("API key saved.");
    return;
  }

  if (convert && !VALID_FORMATS.has(convert)) {
    console.error(`tinify: invalid format: ${convert}. Must be one of: ${[...VALID_FORMATS].join(", ")}`);
    process.exit(1);
  }

  if (method && !VALID_METHODS.has(method)) {
    console.error(`tinify: invalid method: ${method}. Must be one of: ${[...VALID_METHODS].join(", ")}`);
    process.exit(1);
  }

  if (method && !resize) {
    console.error("tinify: --method requires --resize");
    process.exit(1);
  }

  if (!dryRun) {
    const apiKey = await deps.getApiKey();
    deps.setTinifyKey(apiKey);
  }

  const files = await deps.resolveFiles(positional);

  const mode = json ? "json" : deps.isTTY() ? "tui" : "json";
  const ui = deps.createUI(mode, { progress: !noProgress, verbose });

  const options: CompressOptions = { ui };
  if (dryRun) options.dryRun = true;
  if (convert) options.convert = convert as CompressOptions["convert"];
  if (resize) options.resize = buildResizeOptions(resize, method);

  if (output && !output.startsWith("s3://")) {
    deps.mkdirSync(output, { recursive: true });
  }
  if (output) options.output = output;

  const { failures } = await deps.compressFiles(files, options);
  if (failures.length > 0) process.exitCode = 1;
}

async function main() {
  await run(process.argv);
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(`tinify: ${err.message || err}`);
    process.exit(1);
  });
}
