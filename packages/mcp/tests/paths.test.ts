import { expect, test } from "bun:test";
import { resolve } from "node:path";

import { ToolError } from "../src/errors";
import { fullPath } from "../src/paths";

const IS_WINDOWS = process.platform === "win32";

test("~ and ~/photos expand under home", () => {
  expect(fullPath("~", "paths", "/home/u")).toBe(resolve("/home/u"));
  expect(fullPath("~/photos", "paths", "/home/u")).toBe(resolve("/home/u/photos"));
});

test("an absolute path is returned resolved", () => {
  expect(fullPath(resolve("/a/b/../c"), "paths")).toBe(resolve("/a/c"));
});

test("a relative path is refused, naming the parameter", () => {
  expect(() => fullPath("photos/a.png", "output_dir")).toThrow(
    "output_dir must be a full path, got: photos/a.png",
  );
  try {
    fullPath("photos/a.png", "output_dir");
  } catch (err) {
    expect(err).toBeInstanceOf(ToolError);
    expect((err as ToolError).code).toBe("relative-path");
  }
});

test("~user and a lone dot are not full paths", () => {
  expect(() => fullPath("~bob/x", "paths", "/home/u")).toThrow("must be a full path");
  expect(() => fullPath(".", "paths", "/home/u")).toThrow("must be a full path");
});

test.skipIf(!IS_WINDOWS)("Windows: C:\\, ~\\ and UNC paths are full; photos\\a.png is not", () => {
  expect(fullPath("C:\\photos", "paths")).toBe(resolve("C:\\photos"));
  expect(fullPath("~\\x", "paths", "C:\\Users\\u")).toBe(resolve("C:\\Users\\u\\x"));
  expect(fullPath("\\\\server\\share\\a.png", "paths")).toBe(resolve("\\\\server\\share\\a.png"));
  expect(() => fullPath("photos\\a.png", "paths")).toThrow("must be a full path");
});
