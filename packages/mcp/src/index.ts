// stdout is the MCP protocol stream: anything that logs there would corrupt it.
// Send console output to stderr before anything else can log.
for (const method of ["log", "info", "debug"] as const) {
  console[method] = console.error;
}

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import pkg from "../package.json";

if (process.argv.includes("--version")) {
  process.stdout.write(`${pkg.version}\n`);
  process.exit(0);
}

const server = new McpServer({ name: "tinify", version: pkg.version });
await server.connect(new StdioServerTransport());
