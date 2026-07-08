import { mock, spyOn } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import type { UI } from "../src/ui";

export function makeTinifyMock() {
  const _meta = {
    location: mock(() => Promise.resolve("https://example.com/file.png")),
    width: mock(() => Promise.resolve(800)),
    height: mock(() => Promise.resolve(600)),
  };
  const _result = {
    extension: mock(() => Promise.resolve("webp")),
    toFile: mock((_path: string) => Promise.resolve()),
    size: mock(() => Promise.resolve(1000)),
    width: mock(() => Promise.resolve(800)),
    height: mock(() => Promise.resolve(600)),
    mediaType: mock(() => Promise.resolve("image/png")),
  };
  const _source = {
    convert: mock(() => _source),
    resize: mock(() => _source),
    result: mock(() => _result),
    store: mock(() => _meta),
  };
  const tinifyMock = {
    default: {
      key: "",
      fromFile: mock((_path?: string) => _source),
    },
    _source,
    _result,
    _meta,
  };
  return tinifyMock;
}

export function mockExit() {
  return spyOn(process, "exit").mockImplementation((() => {
    throw new Error("EXIT");
  }) as any);
}

let tmpCounter = 0;
export function tempDir(): string {
  const dir = join(tmpdir(), `tinycli-test-${Date.now()}-${tmpCounter++}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function cleanDir(dir: string) {
  rmSync(dir, { recursive: true, force: true });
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

export function touchFile(dir: string, name: string) {
  const filePath = join(dir, name);
  const parent = filePath.substring(0, filePath.lastIndexOf("/"));
  mkdirSync(parent, { recursive: true });
  writeFileSync(filePath, "");
  return filePath;
}
