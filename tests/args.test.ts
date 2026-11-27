import { describe, expect, test } from "bun:test";

import { CliError } from "../src/errors";
import { type ParsedArgs, parseArgs } from "../src/index";

const parse = (...args: string[]) => parseArgs(["bun", "tinify", ...args]);

describe("parseArgs", () => {
  test("collects positional args in order", () => {
    expect(parse("a.png", "b.jpg", "dir/").positional).toEqual(["a.png", "b.jpg", "dir/"]);
  });

  test("no args → compress command, no files", () => {
    expect(parse()).toMatchObject({ command: "compress", positional: [] });
  });

  test.each<[string, keyof ParsedArgs]>([
    ["--help", "help"],
    ["-h", "help"],
    ["--version", "version"],
    ["-V", "version"],
    ["--json", "json"],
    ["--no-progress", "noProgress"],
    ["--dry-run", "dryRun"],
    ["--verbose", "verbose"],
    ["-v", "verbose"],
  ])("%s sets %s (default false)", (flag, field) => {
    expect(parse("img.png")[field]).toBe(false);
    expect(parse("img.png", flag)[field]).toBe(true);
  });

  test.each<[string, keyof ParsedArgs, string]>([
    ["--convert=webp", "convert", "webp"],
    ["--output=s3://bucket/path", "output", "s3://bucket/path"],
    ["--output=a=b", "output", "a=b"],
    ["--resize=800x600", "resize", "800x600"],
    ["--method=cover", "method", "cover"],
  ])("%s → %s", (flag, field, value) => {
    expect(parse("img.png", flag)[field]).toBe(value);
  });

  test("unknown option throws a CliError", () => {
    expect(() => parse("--unknown")).toThrow(CliError);
    expect(() => parse("--unknown")).toThrow("unknown option: --unknown");
  });

  test("a value flag without '=' is an unknown option", () => {
    expect(() => parse("img.png", "--output", "out")).toThrow("unknown option: --output");
  });

  test("-- ends option parsing: later words are files, even dashed ones", () => {
    expect(parse("--", "-weird.png", "config")).toMatchObject({
      command: "compress",
      positional: ["-weird.png", "config"],
    });
  });
});

describe("parseArgs — subcommands", () => {
  test("config --key", () => {
    expect(parse("config", "--key=abc123")).toMatchObject({
      command: "config",
      configKey: "abc123",
    });
  });

  test("register --email --name", () => {
    expect(parse("register", "--email=test@example.com", "--name=Test")).toMatchObject({
      command: "register",
      email: "test@example.com",
      name: "Test",
    });
  });

  test("only the first word can be a subcommand", () => {
    expect(parse("photo.png", "config")).toMatchObject({
      command: "compress",
      positional: ["photo.png", "config"],
    });
  });

  test("./config is a path, not the subcommand", () => {
    expect(parse("./config")).toMatchObject({ command: "compress", positional: ["./config"] });
  });

  test("a subcommand with file arguments throws, pointing at ./name", () => {
    expect(() => parse("config", "photo.png")).toThrow("use ./config");
    expect(() => parse("register", "photo.png")).toThrow("use ./register");
  });

  test("--key outside `config` throws instead of being ignored", () => {
    expect(() => parse("photo.png", "--key=abc")).toThrow("--key only works with `tinify config`");
  });

  test("--email/--name outside `register` throw", () => {
    expect(() => parse("photo.png", "--email=a@b.c")).toThrow("only work with `tinify register`");
    expect(() => parse("config", "--name=x")).toThrow("only work with `tinify register`");
  });
});
