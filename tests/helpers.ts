import { mock, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { ResolvedFile } from "../src/files";
import type { UI } from "../src/ui";

/** Stand-ins for tinify's error classes, with the same hierarchy and `status` field. */
class TinifyError extends Error {
  constructor(
    message = "",
    readonly status?: number,
  ) {
    super(message);
  }
}
class AccountError extends TinifyError {}
class ClientError extends TinifyError {}
class ServerError extends TinifyError {}
class ConnectionError extends TinifyError {}

export function makeTinifyMock() {
  const meta = {
    width: mock(() => Promise.resolve(800)),
    height: mock(() => Promise.resolve(600)),
  };
  const result = {
    extension: mock(() => Promise.resolve("webp")),
    toBuffer: mock(() => Promise.resolve(new Uint8Array(1000))),
    size: mock(() => Promise.resolve(1000)),
    width: mock(() => Promise.resolve(800)),
    height: mock(() => Promise.resolve(600)),
    mediaType: mock(() => Promise.resolve("image/png")),
  };
  const source = {
    convert: mock(() => source),
    resize: mock(() => source),
    result: mock(() => result),
    store: mock((_opts?: unknown) => meta),
  };
  return {
    default: {
      key: "",
      fromFile: mock((_path?: string) => source),
      validate: mock(() => Promise.resolve()),
      Error: TinifyError,
      AccountError,
      ClientError,
      ServerError,
      ConnectionError,
    },
    source,
    result,
    meta,
  };
}

/**
 * One @clack/prompts mock for every test file. Bun's mock.module is global to
 * the test run, so files that mocked different subsets would depend on load order.
 */
export const clackMock = {
  text: mock((_opts?: any): Promise<string | symbol> => Promise.resolve("")),
  isCancel: mock((_v: unknown) => false),
  progress: mock(() => ({
    start: mock(() => {}),
    advance: mock(() => {}),
    stop: mock(() => {}),
  })),
  log: {
    info: mock(() => {}),
    success: mock(() => {}),
    step: mock(() => {}),
    warn: mock(() => {}),
    error: mock(() => {}),
  },
};

export function resetClackMock() {
  clackMock.text.mockReset();
  clackMock.isCancel.mockReset();
  clackMock.isCancel.mockImplementation(() => false);
  clackMock.progress.mockClear();
  for (const fn of Object.values(clackMock.log)) fn.mockClear();
}

/** Sets environment variables; the returned function restores them, deleting any that were unset. */
export function setEnv(vars: Record<string, string | undefined>): () => void {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  applyEnv(vars);
  return () => applyEnv(saved);
}

// `process.env.X = undefined` would store the string "undefined", so unset values are deleted.
function applyEnv(values: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

/** Silences console.log/error; returns the spies and a `restore` to call in afterEach. */
export function silenceConsole() {
  const log = spyOn(console, "log").mockImplementation(() => {});
  const error = spyOn(console, "error").mockImplementation(() => {});
  return {
    log,
    error,
    restore() {
      log.mockRestore();
      error.mockRestore();
    },
  };
}

export function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "tinify-cli-test-"));
}

export function cleanDir(dir: string) {
  rmSync(dir, { recursive: true, force: true });
}

/** Creates `dir/name` (and its parent folders) filled with `size` zero bytes. */
export function touchFile(dir: string, name: string, size = 0): string {
  const filePath = join(dir, name);
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, Buffer.alloc(size));
  return filePath;
}

/** A file on disk, as resolveFiles would report it for an input directory `dir`. */
export function imageFile(dir: string, name: string, size = 1000): ResolvedFile {
  return { filePath: touchFile(dir, name, size), relativePath: name };
}

export function mockUI(): UI {
  return {
    start: mock(() => {}),
    onFileComplete: mock(() => {}),
    onFileError: mock(() => {}),
    finish: mock(() => {}),
    error: mock(() => {}),
    verbose: mock(() => {}),
  };
}
