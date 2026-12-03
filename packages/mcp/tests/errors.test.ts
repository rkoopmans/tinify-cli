import { expect, test } from "bun:test";

import { CliError, OutputCollisionError, OutputIsItselfError } from "@tinify/core/errors";
import type { ErrorCode } from "@tinify/core/errors";

import { ToolError, failureMessage, fromCoreError } from "../src/errors";

const ALL_CODES: ErrorCode[] = [
  "path-not-found",
  "no-images",
  "output-is-file",
  "output-not-creatable",
  "output-not-writable",
  "no-key",
  "key-unreadable",
  "key-rejected",
  "key-check-failed",
];

test.each([
  ["no-key", "no-key"],
  ["output-not-writable", "output-dir-unusable"],
  ["output-is-file", "output-dir-unusable"],
  ["output-not-creatable", "output-dir-unusable"],
  ["no-images", "no-images"],
  ["path-not-found", "path-not-found"],
  ["key-unreadable", "key-unreadable"],
  ["key-rejected", "key-rejected"],
  ["key-check-failed", "key-check-failed"],
])("core %s → %s", (core, tool) => {
  const err = fromCoreError(new CliError("x --output y", 1, core as ErrorCode));
  expect(err).toBeInstanceOf(ToolError);
  expect(err?.code).toBe(tool as never);
});

test("no-key tells how to get and set a key", () => {
  const msg = fromCoreError(new CliError("x", 1, "no-key"))?.message;
  expect(msg).toContain("https://tinypng.com/developers");
  expect(msg).toContain("TINIFY_API_KEY");
  expect(msg).toContain("tinify config --key=<key>");
});

test("errors without a code, and other errors, are not mapped", () => {
  expect(fromCoreError(new CliError("plain"))).toBeUndefined();
  expect(fromCoreError(new Error("boom"))).toBeUndefined();
  expect(fromCoreError("nope")).toBeUndefined();
});

test("no message mentions a CLI flag", () => {
  for (const code of ALL_CODES) {
    const msg = fromCoreError(new CliError("raw --output=/x message", 1, code))?.message ?? "";
    // The one command named is the separate `tinify config` command, which the brief words as is.
    expect(msg.replace("`tinify config --key=<key>`", "")).not.toMatch(/--\w/);
  }
});

test("output_dir problems are worded with the parameter", () => {
  const msg = fromCoreError(new CliError("--output=/x is a file", 1, "output-is-file"))?.message;
  expect(msg).toContain("output_dir");
});

test("an output collision names both images in full", () => {
  const err = new OutputCollisionError("/out/a.png", "/in/x/a.png");
  const msg = failureMessage(err);
  expect(msg).toContain("/out/a.png");
  expect(msg).toContain("/in/x/a.png");
  expect(msg).not.toMatch(/--\w/);
});

test("an output that leads back to the image points at tinify_compress_in_place", () => {
  expect(failureMessage(new OutputIsItselfError())).toBe(
    "output_dir leads back to the image itself; use tinify_compress_in_place to replace it",
  );
});

test("other failures keep their message", () => {
  expect(failureMessage(new Error("timed out"))).toBe("timed out");
});
