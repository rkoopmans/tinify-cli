import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { showFullPaths } from "@tinify/core/files";

import pkg from "../package.json";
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

const server = new McpServer({ name: "tinify", version: pkg.version });
await server.connect(new StdioServerTransport());
