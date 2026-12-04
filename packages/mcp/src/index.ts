import { join } from "node:path";

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { compressFiles } from "@tinify/core/compress";
import { configDir, findApiKey, getApiKey } from "@tinify/core/config";
import { resolveFiles, showFullPaths } from "@tinify/core/files";
import { validateKey } from "@tinify/core/key";
import { lockFiles } from "@tinify/core/lock";
import { loadRecord } from "@tinify/core/record";
import tinify from "tinify";

import pkg from "../package.json";
import { checkAccount } from "./account";
import type { CompressParams } from "./args";
import { DEFAULT_LIMITS, Jobs } from "./jobs";
import { compressJobRunner } from "./run-job";
import { createServer } from "./server";
import { settings } from "./settings";
import { useStderrConsole } from "./stderr-console";

// Imported modules are evaluated first (imports are hoisted); everything after this
// line that uses `console` goes to stderr, because stdout is the protocol stream.
useStderrConsole();
// Messages name files in full, whatever folder the host started this server in.
showFullPaths();

if (process.argv.includes("--version")) {
  process.stdout.write(`${pkg.version}\n`);
  process.exit(0);
}

const { waitMs, imageTimeoutMs } = settings();
const jobs = new Jobs<CompressParams>(
  compressJobRunner({
    getApiKey: () => getApiKey(),
    validateKey,
    resolveFiles,
    compressFiles,
    loadRecord: (warn) => loadRecord(warn),
    setTinifyKey: (key) => {
      tinify.appIdentifier = `TinifyMCP/${pkg.version}`;
      tinify.key = key;
    },
    lock: lockFiles(join(configDir(), "locks")),
    imageTimeoutMs,
    compressionCount: () => tinify.compressionCount ?? undefined,
  }),
  DEFAULT_LIMITS,
);
const account = () =>
  checkAccount({
    fetch,
    endpoint: process.env.TINIFY_API_ENDPOINT || "https://api.tinify.com",
    userAgent: `TinifyMCP/${pkg.version}`,
    findKey: () => findApiKey(),
  });

const server = createServer({ jobs, account, waitMs, version: pkg.version });
await server.connect(new StdioServerTransport());
