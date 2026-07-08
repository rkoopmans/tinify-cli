import { describe, test, expect, beforeEach, afterEach, mock, spyOn } from "bun:test";
import { mockExit, tempDir, cleanDir } from "./helpers";
import { readFileSync } from "fs";
import { join } from "path";

// Real ../src/ui is used — process.stdout.isTTY is naturally falsy in `bun test`.
// Tests that need TTY=true flip process.stdout.isTTY in beforeEach and restore after.

// Mock @clack/prompts
const clackMock = {
  text: mock((_opts?: any) => Promise.resolve("test@example.com")),
  isCancel: mock((v: unknown) => false),
  log: { success: mock(() => {}) },
};
mock.module("@clack/prompts", () => clackMock);

// Use a real temp dir for config (don't mock the config module)
let fakeHome = "/tmp/tinycli-register-test";
mock.module("os", () => ({
  homedir: () => fakeHome,
}));

import { register } from "../src/register";

describe("register", () => {
  let exitSpy: ReturnType<typeof mockExit>;
  let errorSpy: ReturnType<typeof spyOn>;
  let logSpy: ReturnType<typeof spyOn>;
  let fetchMock: ReturnType<typeof spyOn>;
  let origIsTty: typeof process.stdout.isTTY;

  beforeEach(() => {
    fakeHome = tempDir();
    origIsTty = process.stdout.isTTY;
    process.stdout.isTTY = false;
    exitSpy = mockExit();
    errorSpy = spyOn(console, "error").mockImplementation(() => {});
    logSpy = spyOn(console, "log").mockImplementation(() => {});
    fetchMock = spyOn(globalThis, "fetch").mockImplementation((async () =>
      new Response(JSON.stringify({ key: "test-api-key-123" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    ) as any);
  });

  afterEach(() => {
    process.stdout.isTTY = origIsTty;
    exitSpy.mockRestore();
    errorSpy.mockRestore();
    logSpy.mockRestore();
    fetchMock.mockRestore();
    cleanDir(fakeHome);
  });

  test("successful registration with --email and --name", async () => {
    await register({ email: "user@example.com", name: "Test User" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, opts] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.tinify.com/keys");
    expect(opts.method).toBe("POST");
    expect(JSON.parse(opts.body as string)).toEqual({ email: "user@example.com", name: "Test User" });
  });

  test("saves API key to config", async () => {
    await register({ email: "user@example.com", name: "Test" });

    const configPath = join(fakeHome, ".config", "tinify", "config.json");
    const content = JSON.parse(readFileSync(configPath, "utf-8"));
    expect(content.api_key).toBe("test-api-key-123");
  });

  test("sends X-Plugin header", async () => {
    await register({ email: "user@example.com", name: "Test" });

    const [, opts] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = opts.headers as Record<string, string>;
    expect(headers["X-Plugin"]).toMatch(/^tinify-cli\//);
  });

  test("non-interactive without --email exits with error", async () => {
    await expect(register({})).rejects.toThrow("EXIT");
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("--email is required"));
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  test("non-interactive without --name exits with error", async () => {
    await expect(register({ email: "user@example.com" })).rejects.toThrow("EXIT");
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("--name is required"));
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  test("API error exits with error message", async () => {
    fetchMock.mockImplementation(async () =>
      new Response(JSON.stringify({ message: "Invalid email" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      })
    );

    await expect(register({ email: "bad", name: "Test" })).rejects.toThrow("EXIT");
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("registration failed"));
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  test("outputs JSON with key in non-interactive mode", async () => {
    await register({ email: "user@example.com", name: "Test" });

    expect(logSpy).toHaveBeenCalledWith(JSON.stringify({ key: "test-api-key-123" }));
  });
});

describe("register (interactive / TTY)", () => {
  let exitSpy: ReturnType<typeof mockExit>;
  let errorSpy: ReturnType<typeof spyOn>;
  let logSpy: ReturnType<typeof spyOn>;
  let fetchMock: ReturnType<typeof spyOn>;
  let origIsTty: typeof process.stdout.isTTY;

  beforeEach(() => {
    fakeHome = tempDir();
    origIsTty = process.stdout.isTTY;
    process.stdout.isTTY = true;
    exitSpy = mockExit();
    errorSpy = spyOn(console, "error").mockImplementation(() => {});
    logSpy = spyOn(console, "log").mockImplementation(() => {});
    fetchMock = spyOn(globalThis, "fetch").mockImplementation((async () =>
      new Response(JSON.stringify({ key: "interactive-key" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    ) as any);
    clackMock.text.mockClear();
    clackMock.isCancel.mockReset();
    clackMock.isCancel.mockImplementation(() => false);
    clackMock.log.success.mockClear();
  });

  afterEach(() => {
    process.stdout.isTTY = origIsTty;
    exitSpy.mockRestore();
    errorSpy.mockRestore();
    logSpy.mockRestore();
    fetchMock.mockRestore();
    cleanDir(fakeHome);
  });

  test("prompts for missing email via clack.text", async () => {
    clackMock.text
      .mockImplementationOnce(() => Promise.resolve("typed@example.com"))
      .mockImplementationOnce(() => Promise.resolve("Typed Name"));

    await register({});

    expect(clackMock.text).toHaveBeenCalledTimes(2);
    const emailCall = (clackMock.text.mock.calls[0] as any)[0] as { message: string };
    expect(emailCall.message).toBe("Email address:");
    const [, opts] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(opts.body as string)).toEqual({ email: "typed@example.com", name: "Typed Name" });
  });

  test("prompts only for missing name when email provided", async () => {
    clackMock.text.mockImplementationOnce(() => Promise.resolve("Typed Name"));

    await register({ email: "given@example.com" });

    expect(clackMock.text).toHaveBeenCalledTimes(1);
    const nameCall = (clackMock.text.mock.calls[0] as any)[0] as { message: string };
    expect(nameCall.message).toBe("Name:");
    const [, opts] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(opts.body as string)).toEqual({ email: "given@example.com", name: "Typed Name" });
  });

  test("validates email contains @", async () => {
    clackMock.text
      .mockImplementationOnce((opts: any) => {
        expect(opts.validate("no-at-sign")).toBe("Please enter a valid email");
        expect(opts.validate("good@x.com")).toBeUndefined();
        return Promise.resolve("good@x.com");
      })
      .mockImplementationOnce(() => Promise.resolve("Name"));

    await register({});
  });

  test("validates name is non-empty", async () => {
    clackMock.text
      .mockImplementationOnce(() => Promise.resolve("a@b.com"))
      .mockImplementationOnce((opts: any) => {
        expect(opts.validate("")).toBe("Please enter a name");
        expect(opts.validate("Alice")).toBeUndefined();
        return Promise.resolve("Alice");
      });

    await register({});
  });

  test("cancel during email prompt → process.exit(0)", async () => {
    clackMock.isCancel.mockImplementationOnce(() => true);
    clackMock.text.mockImplementationOnce(() => Promise.resolve(Symbol("cancel") as any));

    await expect(register({})).rejects.toThrow("EXIT");
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("cancel during name prompt → process.exit(0)", async () => {
    clackMock.text
      .mockImplementationOnce(() => Promise.resolve("a@b.com"))
      .mockImplementationOnce(() => Promise.resolve(Symbol("cancel") as any));
    // First isCancel call (email) → false; second (name) → true
    clackMock.isCancel
      .mockImplementationOnce(() => false)
      .mockImplementationOnce(() => true);

    await expect(register({ })).rejects.toThrow("EXIT");
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("uses clack.log.success in TTY mode (not console.log)", async () => {
    await register({ email: "a@b.com", name: "Alice" });

    expect(clackMock.log.success).toHaveBeenCalledWith(expect.stringContaining("API key saved"));
    expect(logSpy).not.toHaveBeenCalled();
  });

  test("API failure with no JSON body uses statusText", async () => {
    fetchMock.mockImplementation(async () =>
      new Response("not json", { status: 503, statusText: "Service Unavailable" })
    );

    await expect(register({ email: "a@b.com", name: "Alice" })).rejects.toThrow("EXIT");
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("Service Unavailable"));
  });

  test("API error uses err.error field as fallback", async () => {
    fetchMock.mockImplementation(async () =>
      new Response(JSON.stringify({ error: "Quota exceeded" }), { status: 429 })
    );

    await expect(register({ email: "a@b.com", name: "Alice" })).rejects.toThrow("EXIT");
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("Quota exceeded"));
  });
});
