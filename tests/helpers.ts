import { mock, spyOn } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

export function makeTinifyMock() {
  const _meta = { location: mock(() => Promise.resolve("https://example.com/file.png")) };
  const _result = { extension: mock(() => Promise.resolve("webp")) };
  const _source = {
    convert: mock(() => _source),
    resize: mock(() => _source),
    result: mock(() => _result),
    toFile: mock((_path: string) => Promise.resolve()),
    store: mock(() => _meta),
  };
  const tinifyMock = {
    default: {
      key: "",
      fromFile: mock(() => _source),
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

export function touchFile(dir: string, name: string) {
  const filePath = join(dir, name);
  const parent = filePath.substring(0, filePath.lastIndexOf("/"));
  mkdirSync(parent, { recursive: true });
  writeFileSync(filePath, "");
  return filePath;
}
