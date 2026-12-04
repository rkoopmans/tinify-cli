/**
 * The files that name the package must agree: package.json (npm), manifest.json (the
 * Claude desktop extension) and server.json (the MCP Registry). A release bumps the
 * version in all of them, so a mismatch here is a missed bump.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import pkg from "../package.json";

const read = (name: string) =>
  JSON.parse(readFileSync(join(import.meta.dir, "..", name), "utf8")) as Record<string, any>;
const manifest = read("manifest.json");
const server = read("server.json");

test("manifest.json, server.json and package.json agree on version and name", () => {
  expect(manifest.version).toBe(pkg.version);
  expect(server.version).toBe(pkg.version);
  expect(server.packages[0].version).toBe(pkg.version);
  expect(server.packages[0].identifier).toBe(pkg.name);
  expect(server.repository.subfolder).toBe(pkg.repository.directory);
  expect(manifest.compatibility.runtimes.node).toBe(">=20.12.0");
});

test("server.json's name equals package.json's mcpName", () => {
  expect(server.name).toBe(pkg.mcpName);
});
