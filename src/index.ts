#!/usr/bin/env bun

import tinify from "tinify";
import { getApiKey, setApiKey } from "./config";
import { resolveFiles } from "./files";
import { compressFiles, type CompressOptions } from "./compress";
import { mkdirSync } from "fs";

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

Options:
  --convert=<fmt>   Convert to format (see above)
  --output=<path>   Output directory or s3://bucket/path
  --pretty          Human-readable output (default: JSON)
  --help            Show this help

Config:
  export TINIFY_API_KEY=<key>
  tinify config --key=<key>
  Get a key: https://tinypng.com/developers
`;

const VALID_FORMATS = new Set(["best", "webp", "avif", "jpeg"]);

function parseArgs(argv: string[]) {
  const args = argv.slice(2);
  const positional: string[] = [];
  let convert: string | undefined;
  let output: string | undefined;
  let help = false;
  let pretty = false;
  let configKey: string | undefined;
  let isConfig = false;

  for (const arg of args) {
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg.startsWith("--convert=")) {
      convert = arg.slice("--convert=".length);
    } else if (arg.startsWith("--output=")) {
      output = arg.slice("--output=".length);
    } else if (arg === "--pretty") {
      pretty = true;
    } else if (arg === "config") {
      isConfig = true;
    } else if (arg.startsWith("--key=")) {
      configKey = arg.slice("--key=".length);
    } else if (arg === "register") {
      console.log("Registration not yet implemented. Get a key at: https://tinypng.com/developers");
      process.exit(0);
    } else if (!arg.startsWith("-")) {
      positional.push(arg);
    } else {
      console.error(`Unknown option: ${arg}`);
      process.exit(1);
    }
  }

  return { positional, convert, output, pretty, help, isConfig, configKey };
}

async function main() {
  const { positional, convert, output, pretty, help, isConfig, configKey } = parseArgs(process.argv);

  if (help || (positional.length === 0 && !isConfig)) {
    console.log(HELP);
    process.exit(0);
  }

  if (isConfig) {
    if (!configKey) {
      console.error("Usage: tinify config --key=<api_key>");
      process.exit(1);
    }
    await setApiKey(configKey);
    console.log("API key saved.");
    return;
  }

  if (convert && !VALID_FORMATS.has(convert)) {
    console.error(`Invalid format: ${convert}. Must be one of: ${[...VALID_FORMATS].join(", ")}`);
    process.exit(1);
  }

  const apiKey = await getApiKey();
  tinify.key = apiKey;

  const files = await resolveFiles(positional);

  const options: CompressOptions = { pretty };
  if (convert) options.convert = convert as CompressOptions["convert"];

  if (output && !output.startsWith("s3://")) {
    mkdirSync(output, { recursive: true });
  }
  if (output) options.output = output;

  await compressFiles(files, options);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
