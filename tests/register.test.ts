import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

import { clackMock, resetClackMock, silenceConsole } from "./helpers";

mock.module("@clack/prompts", () => clackMock);

import { CliError } from "../src/errors";
import { register } from "../src/register";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let consoleSpy: ReturnType<typeof silenceConsole>;
let fetchMock: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;
let saveKey: ReturnType<typeof mock<(key: string) => Promise<void>>>;
let originalIsTTY: typeof process.stdout.isTTY;

beforeEach(() => {
  resetClackMock();
  consoleSpy = silenceConsole();
  fetchMock = spyOn(globalThis, "fetch").mockImplementation((async () =>
    jsonResponse({ key: "test-api-key-123" }, 202)) as never);
  saveKey = mock(async () => {});
  originalIsTTY = process.stdout.isTTY;
  process.stdout.isTTY = false;
});

afterEach(() => {
  process.stdout.isTTY = originalIsTTY;
  consoleSpy.restore();
  fetchMock.mockRestore();
});

function sentBody() {
  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return JSON.parse(init.body as string);
}

describe("non-interactive", () => {
  test("posts email and name with the X-Plugin header, then saves the key", async () => {
    await register({ email: "user@example.com", name: "Test User" }, saveKey);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.tinify.com/keys");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["X-Plugin"]).toMatch(/^tinify-cli\//);
    expect(sentBody()).toEqual({ email: "user@example.com", name: "Test User" });
    expect(saveKey).toHaveBeenCalledWith("test-api-key-123");
  });

  test("prints a JSON status, never the key itself", async () => {
    await register({ email: "user@example.com", name: "Test" }, saveKey);

    const printed = consoleSpy.log.mock.calls[0]![0] as string;
    expect(JSON.parse(printed)).toMatchObject({ status: "saved" });
    expect(printed).not.toContain("test-api-key-123");
  });

  test.each([
    [{}, "--email is required"],
    [{ email: "user@example.com" }, "--name is required"],
  ])("%o → CliError %s, nothing sent", async (options, message) => {
    await expect(register(options, saveKey)).rejects.toThrow(message);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test.each([
    ["the message", jsonResponse({ message: "Invalid email" }, 400), "Invalid email"],
    ["the error field", jsonResponse({ error: "Quota exceeded" }, 429), "Quota exceeded"],
    [
      "the status text for a non-JSON body",
      new Response("not json", { status: 503, statusText: "Service Unavailable" }),
      "Service Unavailable",
    ],
  ])("API error → CliError with %s", async (_, response, message) => {
    fetchMock.mockImplementation((async () => response) as never);
    const err = await register({ email: "a@b.com", name: "A" }, saveKey).catch((e) => e);
    expect(err).toBeInstanceOf(CliError);
    expect(err.message).toBe(`registration failed: ${message}`);
    expect(saveKey).not.toHaveBeenCalled();
  });

  test("a response without a key → CliError, nothing saved", async () => {
    fetchMock.mockImplementation((async () => jsonResponse({})) as never);
    await expect(register({ email: "a@b.com", name: "A" }, saveKey)).rejects.toThrow(
      "did not contain a key",
    );
    expect(saveKey).not.toHaveBeenCalled();
  });

  test("network failure → CliError", async () => {
    fetchMock.mockImplementation((async () => {
      throw new TypeError("fetch failed");
    }) as never);
    await expect(register({ email: "a@b.com", name: "A" }, saveKey)).rejects.toThrow(
      "could not reach Tinify (fetch failed)",
    );
  });
});

describe("interactive (TTY)", () => {
  beforeEach(() => {
    process.stdout.isTTY = true;
  });

  test("prompts for a missing email and name", async () => {
    clackMock.text
      .mockImplementationOnce(async () => "typed@example.com")
      .mockImplementationOnce(async () => "Typed Name");

    await register({}, saveKey);

    expect(clackMock.text.mock.calls.map(([o]) => o.message)).toEqual(["Email address:", "Name:"]);
    expect(sentBody()).toEqual({ email: "typed@example.com", name: "Typed Name" });
  });

  test("prompts only for what is missing", async () => {
    clackMock.text.mockImplementationOnce(async () => "Typed Name");

    await register({ email: "given@example.com" }, saveKey);

    expect(clackMock.text).toHaveBeenCalledTimes(1);
    expect(sentBody()).toEqual({ email: "given@example.com", name: "Typed Name" });
  });

  test("the prompts validate: email needs an @, name can't be empty", async () => {
    clackMock.text.mockImplementation(async () => "x@y.z");
    await register({}, saveKey);

    const [email, name] = clackMock.text.mock.calls.map(([options]) => options);
    expect(email.validate("no-at-sign")).toBe("Please enter a valid email");
    expect(email.validate("good@x.com")).toBeUndefined();
    expect(name.validate("")).toBe("Please enter a name");
    expect(name.validate("Alice")).toBeUndefined();
  });

  test("cancelling → CliError with exit code 0, nothing sent", async () => {
    clackMock.text.mockImplementationOnce(async () => Symbol("cancel"));
    clackMock.isCancel.mockImplementationOnce(() => true);

    const err = await register({}, saveKey).catch((e) => e);

    expect(err).toBeInstanceOf(CliError);
    expect(err.exitCode).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("success is shown with clack, not printed to stdout", async () => {
    await register({ email: "a@b.com", name: "Alice" }, saveKey);
    expect(clackMock.log.success).toHaveBeenCalledWith(expect.stringContaining("API key saved"));
    expect(consoleSpy.log).not.toHaveBeenCalled();
  });
});
