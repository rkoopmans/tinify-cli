import { describe, test, expect, beforeEach, afterEach, spyOn, mock } from "bun:test";
import { mockExit, tempDir, cleanDir } from "./helpers";
import { join } from "path";
import { mkdirSync, writeFileSync, readFileSync } from "fs";

let fakeHome = "/tmp/tinycli-config-init";

mock.module("os", () => ({
  homedir: () => fakeHome,
}));

import { getApiKey, setApiKey } from "../src/config";

describe("getApiKey", () => {
  let exitSpy: ReturnType<typeof mockExit>;
  let errorSpy: ReturnType<typeof spyOn>;
  let origEnvKey: string | undefined;

  beforeEach(() => {
    fakeHome = tempDir();
    exitSpy = mockExit();
    errorSpy = spyOn(console, "error").mockImplementation(() => {});
    origEnvKey = process.env.TINIFY_API_KEY;
    delete process.env.TINIFY_API_KEY;
  });

  afterEach(() => {
    cleanDir(fakeHome);
    exitSpy.mockRestore();
    errorSpy.mockRestore();
    if (origEnvKey !== undefined) {
      process.env.TINIFY_API_KEY = origEnvKey;
    } else {
      delete process.env.TINIFY_API_KEY;
    }
  });

  test("returns TINIFY_API_KEY env var when set", async () => {
    process.env.TINIFY_API_KEY = "env-key-123";
    const key = await getApiKey();
    expect(key).toBe("env-key-123");
  });

  test("returns api_key from config file when no env var", async () => {
    const configDir = join(fakeHome, ".config", "tinify");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "config.json"), JSON.stringify({ api_key: "file-key-456" }));

    const key = await getApiKey();
    expect(key).toBe("file-key-456");
  });

  test("prefers env var over config file", async () => {
    process.env.TINIFY_API_KEY = "env-key";
    const configDir = join(fakeHome, ".config", "tinify");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "config.json"), JSON.stringify({ api_key: "file-key" }));

    const key = await getApiKey();
    expect(key).toBe("env-key");
  });

  test("exits when neither exists", async () => {
    await expect(getApiKey()).rejects.toThrow("EXIT");
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  test("exits when config has no api_key field", async () => {
    const configDir = join(fakeHome, ".config", "tinify");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "config.json"), JSON.stringify({ other: "value" }));

    await expect(getApiKey()).rejects.toThrow("EXIT");
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  test("logs helpful setup instructions before exiting", async () => {
    await expect(getApiKey()).rejects.toThrow("EXIT");
    const msg = errorSpy.mock.calls[0][0];
    expect(msg).toContain("TINIFY_API_KEY");
    expect(msg).toContain("tinypng.com/developers");
  });
});

describe("setApiKey", () => {
  beforeEach(() => {
    fakeHome = tempDir();
  });

  afterEach(() => {
    cleanDir(fakeHome);
  });

  test("creates config directory and writes api_key as JSON", async () => {
    await setApiKey("new-key-789");
    const configPath = join(fakeHome, ".config", "tinify", "config.json");
    const content = JSON.parse(readFileSync(configPath, "utf-8"));
    expect(content.api_key).toBe("new-key-789");
  });

  test("overwrites existing config", async () => {
    await setApiKey("first-key");
    await setApiKey("second-key");
    const configPath = join(fakeHome, ".config", "tinify", "config.json");
    const content = JSON.parse(readFileSync(configPath, "utf-8"));
    expect(content.api_key).toBe("second-key");
  });
});
