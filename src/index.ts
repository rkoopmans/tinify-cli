#!/usr/bin/env bun

import tinify from "tinify";
import { getApiKey, setApiKey } from "./config";
import { resolveFiles } from "./files";
import { compressFiles, type CompressOptions, type ResizeOptions } from "./compress";
import { createUI, isTTY } from "./ui";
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
  --json            Force JSON output (default in non-TTY)
  --no-progress     Disable progress bar
  --version, -V     Show version
  --help            Show this help

S3 Upload:
  tinify <files> --output=s3://bucket/path/
  Requires AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY env vars.
  Optional: AWS_REGION (defaults to us-east-1)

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

export function parseArgs(argv: string[]) {
  const args = argv.slice(2);
  const positional: string[] = [];
  let convert: string | undefined;
  let output: string | undefined;
  let help = false;
  let version = false;
  let json = false;
  let noProgress = false;
  let configKey: string | undefined;
  let isConfig = false;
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
    } else if (arg.startsWith("--resize=")) {
      resize = arg.slice("--resize=".length);
    } else if (arg.startsWith("--method=")) {
      method = arg.slice("--method=".length);
    } else if (arg === "config") {
      isConfig = true;
    } else if (arg.startsWith("--key=")) {
      configKey = arg.slice("--key=".length);
    } else if (arg === "register") {
      console.error("tinify: registration not yet implemented. Get a key at: https://tinypng.com/developers");
      process.exit(1);
    } else if (!arg.startsWith("-")) {
      positional.push(arg);
    } else {
      console.error(`tinify: unknown option: ${arg}`);
      process.exit(1);
    }
  }

  return { positional, convert, output, json, noProgress, help, version, isConfig, configKey, resize, method };
}

async function main() {
  const { positional, convert, output, json, noProgress, help, version, isConfig, configKey, resize, method } = parseArgs(process.argv);

  if (version) {
    console.log(pkg.version);
    process.exit(0);
  }

  if (help) {
    console.log(HELP);
    process.exit(0);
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
    await setApiKey(configKey);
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

  const apiKey = await getApiKey();
  tinify.key = apiKey;

  const files = await resolveFiles(positional);

  const mode = json ? "json" : isTTY() ? "tui" : "json";
  const ui = createUI(mode, { progress: !noProgress });

  const options: CompressOptions = { ui };
  if (convert) options.convert = convert as CompressOptions["convert"];

  if (resize) {
    const dims = parseResize(resize);
    let resizeMethod: ResizeOptions["method"];
    if (method) {
      resizeMethod = method as ResizeOptions["method"];
    } else if (dims.width && dims.height) {
      resizeMethod = "fit";
    } else {
      resizeMethod = "scale";
    }
    options.resize = { method: resizeMethod, ...dims };
  }

  if (output && !output.startsWith("s3://")) {
    mkdirSync(output, { recursive: true });
  }
  if (output) options.output = output;

  await compressFiles(files, options);
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(`tinify: ${err.message || err}`);
    process.exit(1);
  });
}
