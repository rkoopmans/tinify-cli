#!/usr/bin/env bun

import tinify from "tinify";

import pkg from "../package.json";
import { REGISTER_ENABLED } from "./build-flags";
import { type CompressOptions, compressFiles } from "./compress";
import { getApiKey, setApiKey } from "./config";
import { CliError } from "./errors";
import { resolveFiles } from "./files";
import { CONVERT_FORMATS, CONVERT_HELP, isConvertFormat } from "./formats";
import { parseOutputTarget } from "./output";
import { register } from "./register";
import { buildResizeOptions, RESIZE_HELP } from "./resize";
import { createUI, isTTY } from "./ui";

const HELP = `tinify — Compress images using the Tinify API

Usage:
  tinify <files...>                Compress images in place
  tinify <directory>               Compress all images in a directory
  tinify <files> --convert=<fmt>   Convert image format

Formats:
${CONVERT_HELP}

Resize:
  --resize=WxH        Resize within width and height
  --resize=Wx         Scale to width
  --resize=xH         Scale to height
  --method=<method>   How to resize (needs --resize):
${RESIZE_HELP}

Options:
  --convert=<fmt>   Convert to format (see above)
  --output=<path>   Output directory or s3://bucket/path/
  --dry-run         Show what would be done, without an API key or API calls
  --json            Force JSON output (default in non-TTY)
  --no-progress     Disable progress bar
  --verbose, -v     Show detailed output
  --version, -V     Show version
  --help, -h        Show this help
  --                Treat everything after this as a file

S3 Upload:
  tinify <files> --output=s3://bucket/path/
  Requires AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY env vars.
  Optional: AWS_REGION (defaults to us-east-1)
${
  REGISTER_ENABLED
    ? `
Register:
  tinify register                                Register interactively
  tinify register --email=<email> --name=<name>  Register non-interactively
`
    : ""
}
Config:
  export TINIFY_API_KEY=<key>
  tinify config --key=<key>
  Get a key: https://tinypng.com/developers
`;

type Command = "compress" | "config" | "register";

export interface ParsedArgs {
  command: Command;
  positional: string[];
  convert?: string;
  output?: string;
  resize?: string;
  method?: string;
  configKey?: string;
  email?: string;
  name?: string;
  json: boolean;
  noProgress: boolean;
  dryRun: boolean;
  verbose: boolean;
  help: boolean;
  version: boolean;
}

type ValueField = "convert" | "output" | "resize" | "method" | "configKey" | "email" | "name";

const VALUE_FLAGS: ReadonlyArray<readonly [prefix: string, field: ValueField]> = [
  ["--convert=", "convert"],
  ["--output=", "output"],
  ["--resize=", "resize"],
  ["--method=", "method"],
  ["--key=", "configKey"],
  ["--email=", "email"],
  ["--name=", "name"],
];

const BOOLEAN_FLAGS: Record<
  string,
  "json" | "noProgress" | "dryRun" | "verbose" | "help" | "version"
> = {
  "--json": "json",
  "--no-progress": "noProgress",
  "--dry-run": "dryRun",
  "--verbose": "verbose",
  "-v": "verbose",
  "--help": "help",
  "-h": "help",
  "--version": "version",
  "-V": "version",
};

function isCommand(word: string): word is Exclude<Command, "compress"> {
  return word === "config" || word === "register";
}

export function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    command: "compress",
    positional: [],
    json: false,
    noProgress: false,
    dryRun: false,
    verbose: false,
    help: false,
    version: false,
  };
  let endOfOptions = false;

  for (const arg of argv.slice(2)) {
    if (endOfOptions || !arg.startsWith("-")) {
      // A subcommand is only recognised as the first word, so it can't swallow
      // a file argument that happens to be called "config" or "register".
      if (
        !endOfOptions &&
        parsed.positional.length === 0 &&
        parsed.command === "compress" &&
        isCommand(arg)
      ) {
        parsed.command = arg;
      } else {
        parsed.positional.push(arg);
      }
      continue;
    }
    if (arg === "--") {
      endOfOptions = true;
      continue;
    }
    const flag = BOOLEAN_FLAGS[arg];
    if (flag) {
      parsed[flag] = true;
      continue;
    }
    const match = VALUE_FLAGS.find(([prefix]) => arg.startsWith(prefix));
    if (!match) throw new CliError(`unknown option: ${arg}`);
    const [prefix, field] = match;
    parsed[field] = arg.slice(prefix.length);
  }

  if (parsed.configKey !== undefined && parsed.command !== "config") {
    throw new CliError("--key only works with `tinify config`");
  }
  if ((parsed.email !== undefined || parsed.name !== undefined) && parsed.command !== "register") {
    throw new CliError("--email and --name only work with `tinify register`");
  }
  if (parsed.command !== "compress" && parsed.positional.length > 0) {
    throw new CliError(
      `\`tinify ${parsed.command}\` takes no file arguments. ` +
        `To compress a directory named "${parsed.command}", use ./${parsed.command}`,
    );
  }
  return parsed;
}

/** Turns the compress flags into options, rejecting bad values before any file or network access. */
export function buildCompressOptions(args: ParsedArgs): Omit<CompressOptions, "ui"> {
  const { convert, resize, method, dryRun } = args;
  if (convert !== undefined && !isConvertFormat(convert)) {
    throw new CliError(`invalid format: ${convert}. Must be one of: ${CONVERT_FORMATS.join(", ")}`);
  }
  if (method !== undefined && resize === undefined) {
    throw new CliError("--method requires --resize");
  }
  return {
    output: parseOutputTarget(args.output),
    ...(convert !== undefined && { convert }),
    ...(resize !== undefined && { resize: buildResizeOptions(resize, method) }),
    ...(dryRun && { dryRun }),
  };
}

/** Checks the key with Tinify before any upload. The request does not count as a compression. */
async function validateKey(): Promise<void> {
  try {
    await tinify.validate();
  } catch (err) {
    if (err instanceof tinify.AccountError) {
      throw new CliError(`API key rejected by Tinify: ${err.message}`);
    }
    throw new CliError(`could not validate the API key: ${(err as Error).message}`);
  }
}

export interface Deps {
  getApiKey: typeof getApiKey;
  setApiKey: typeof setApiKey;
  validateKey: () => Promise<void>;
  resolveFiles: typeof resolveFiles;
  compressFiles: typeof compressFiles;
  register: typeof register;
  createUI: typeof createUI;
  setTinifyKey: (key: string) => void;
  registerEnabled: boolean;
  isTTY: () => boolean;
}

const defaultDeps: Deps = {
  getApiKey,
  setApiKey,
  validateKey,
  resolveFiles,
  compressFiles,
  register,
  createUI,
  setTinifyKey: (key) => {
    tinify.key = key;
  },
  registerEnabled: REGISTER_ENABLED,
  isTTY,
};

/** Runs the CLI and returns its exit code. User errors are thrown as CliError. */
export async function run(argv: string[], deps: Deps = defaultDeps): Promise<number> {
  const args = parseArgs(argv);

  if (args.version) {
    console.log(pkg.version);
    return 0;
  }

  if (args.help) {
    console.log(HELP);
    return 0;
  }

  if (args.command === "register") {
    if (!deps.registerEnabled) {
      throw new CliError(
        "registration not yet available. Get a key at: https://tinypng.com/developers",
      );
    }
    await deps.register({ email: args.email, name: args.name });
    return 0;
  }

  if (args.command === "config") {
    if (!args.configKey) {
      throw new CliError(
        'usage: tinify config --key=<api_key>\nTo compress a directory named "config", use ./config',
      );
    }
    await deps.setApiKey(args.configKey);
    console.log("API key saved.");
    return 0;
  }

  if (args.positional.length === 0) {
    throw new CliError("usage: tinify <files...> [options]. See tinify --help");
  }

  const options = buildCompressOptions(args);
  const mode = args.json || !deps.isTTY() ? "json" : "tui";
  const ui = deps.createUI(mode, { progress: !args.noProgress, verbose: args.verbose });
  const files = await deps.resolveFiles(args.positional, (message) => ui.error(message));

  if (!args.dryRun) {
    deps.setTinifyKey(await deps.getApiKey());
    await deps.validateKey();
  }

  const { failures } = await deps.compressFiles(files, { ...options, ui });
  return failures.length > 0 ? 1 : 0;
}

if (import.meta.main) {
  run(process.argv).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      if (message) console.error(`tinify: ${message}`);
      process.exit(err instanceof CliError ? err.exitCode : 1);
    },
  );
}
