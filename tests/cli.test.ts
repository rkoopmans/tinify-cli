/**
 * Integration tests: the built CLI run as a separate process. The npm package (on Node)
 * gets the full set; the Bun binary has to show that it runs, and gets the tests of what
 * depends on the runtime: piped output and signals. Nothing here calls the Tinify API:
 * live.e2e.ts does that.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import pkg from "../package.json";
import {
  type BuiltCli,
  buildCli,
  endsWithin,
  runCli,
  runCliPiped,
  startCliPiped,
  until,
} from "./cli-harness";
import { cleanDir, tempDir, touchFile } from "./helpers";

let built: BuiltCli | undefined;
let work: string;
let home: string;

beforeAll(() => {
  built = buildCli();
}, 120_000);
// If the build failed, there is nothing to clean up, and the build's error is the one to see.
afterAll(() => {
  if (built) cleanDir(built.dir);
});

beforeEach(() => {
  work = tempDir();
  home = join(work, "home");
  mkdirSync(home);
});
afterEach(() => cleanDir(work));

const AWS = { AWS_ACCESS_KEY_ID: "AKIDEXAMPLE", AWS_SECRET_ACCESS_KEY: "secret" };

/** The compiled Bun binary. */
const bun = (...args: string[]) => runCli(built!.bunBinary, args, { cwd: work, home });

/** The `tinify` command installed from the npm package, on Node. */
const tinify = (args: string[], env: Record<string, string> = {}) =>
  runCli(built!.nodeBin, args, { cwd: work, home, env });

describe("the Bun binary runs", () => {
  test("--version and `tinify version` print the version", () => {
    for (const args of [["--version"], ["version"]]) {
      expect(bun(...args)).toEqual({ code: 0, stdout: `${pkg.version}\n`, stderr: "" });
    }
  });

  test("a dry run lists the image as JSON", () => {
    const image = touchFile(work, "a.png", 10);
    const { code, stdout } = bun(image, "--dry-run");
    expect(code).toBe(0);
    expect(JSON.parse(stdout).results[0]).toMatchObject({ path: image, input: { size: 10 } });
  });
});

describe("piped JSON output", () => {
  test.each(["bunBinary", "nodeBin"] as const)(
    "%s: JSON longer than a pipe's 64 KB buffer arrives whole",
    (bin) => {
      const images = join(work, "images");
      const count = 1000;
      for (let i = 0; i < count; i++) touchFile(images, `img${i}.png`, 10);

      const { code, stdout } = runCliPiped(built![bin], [images, "--dry-run"], {
        cwd: work,
        home,
      });

      expect(code).toBe(0);
      expect(JSON.parse(stdout).results).toHaveLength(count);
      expect(Buffer.byteLength(stdout)).toBeGreaterThan(64 * 1024);
    },
  );
});

describe("JSON that can't be written", () => {
  // /dev/full refuses every write with ENOSPC, as a full disk does. Linux only.
  test.skipIf(!existsSync("/dev/full")).each(["bunBinary", "nodeBin"] as const)(
    "%s: to a full disk → exit 1, and says so on stderr",
    (bin) => {
      const image = touchFile(work, "a.png", 10);
      const { code, stdout, stderr } = runCli(
        "bash",
        ["-c", '"$@" > /dev/full', "bash", built![bin], image, "--dry-run"],
        { cwd: work, home },
      );
      expect(code).toBe(1);
      expect(stdout).toBe("");
      expect(stderr).toStartWith("tinify: couldn't write the results: ");
      expect(stderr).toContain("ENOSPC");
    },
  );
});

describe("stopping a run", () => {
  const count = 20_000;
  let many: string;
  beforeAll(() => {
    // Enough images that a dry run takes most of a second, so a stop lands mid-run.
    many = tempDir();
    for (let i = 0; i < count; i++) writeFileSync(join(many, `img${i}.png`), "");
  });
  afterAll(() => cleanDir(many));

  test.each([
    ["bunBinary", "SIGINT"],
    ["bunBinary", "SIGTERM"],
    ["nodeBin", "SIGINT"],
    ["nodeBin", "SIGTERM"],
  ] as const)(
    "%s, %s mid-run: ends killed by it, after writing the whole JSON",
    async (bin, signal) => {
      // gone.png, given last, is warned about once every image is found: tinify listens
      // for stops a moment later, and compresses for most of a second after that.
      const proc = startCliPiped(built![bin], [many, "gone.png", "--dry-run"], {
        cwd: work,
        home,
      });
      try {
        const stderr = proc.stderr.getReader();
        const decoder = new TextDecoder();
        let warnings = decoder.decode((await stderr.read()).value);
        expect(warnings).toContain("not found: gone.png");
        await Bun.sleep(100);
        proc.kill(signal);

        expect(await endsWithin(proc, 10_000)).toBe(true);
        expect(proc.signalCode).toBe(signal);
        const { results, failures } = JSON.parse(await new Response(proc.stdout).text());
        expect(results.length + failures.length).toBe(count);
        expect(failures.at(-1)).toMatchObject({ message: "not processed: interrupted" });
        for (let chunk = await stderr.read(); !chunk.done; chunk = await stderr.read()) {
          warnings += decoder.decode(chunk.value);
        }
        expect(warnings).toContain("file(s) not processed.");
      } finally {
        if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
      }
    },
    30_000,
  );
});

describe("stopping while the JSON is written", () => {
  test.each(["bunBinary", "nodeBin"] as const)(
    "%s: a stop while the reader has stopped reading ends tinify at once, by that signal",
    async (bin) => {
      const images = join(work, "images");
      for (let i = 0; i < 2000; i++) touchFile(images, `img${i}.png`);
      // Takes the first byte, then stops reading, as `tinify … | less` left on its first
      // page: the rest of the JSON can't fit in the pipe.
      const started = join(work, "started");
      const reader =
        "exec sh -c 'echo $$ > reader.pid; dd bs=1 count=1 of=started 2>/dev/null; exec sleep 60'" +
        " > /dev/null 2>&1";
      const proc = startCliPiped(built![bin], [images, "--dry-run"], { cwd: work, home }, reader);
      try {
        await until(() => existsSync(started) && statSync(started).size === 1, 20_000, "the JSON");
        proc.kill("SIGTERM");

        expect(await endsWithin(proc, 5_000)).toBe(true);
        expect(proc.signalCode).toBe("SIGTERM");
      } finally {
        if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
        const readerPid = Number(readFileSync(join(work, "reader.pid"), "utf-8"));
        try {
          process.kill(readerPid, "SIGKILL");
        } catch {
          // Already gone.
        }
      }
    },
    40_000,
  );
});

describe("the npm package on Node", () => {
  test("--version, -V and `tinify version` print package.json's version", () => {
    for (const args of [["--version"], ["-V"], ["version"]]) {
      expect(tinify(args)).toEqual({ code: 0, stdout: `${pkg.version}\n`, stderr: "" });
    }
  });

  test("--help shows usage, the version command and register", () => {
    const { code, stdout } = tinify(["--help"]);
    expect(code).toBe(0);
    for (const text of ["Usage:", "tinify version", "tinify register", "--dry-run"]) {
      expect(stdout).toContain(text);
    }
  });

  test("register without a terminal prints where to get a key and how to save it", () => {
    expect(tinify(["register"])).toEqual({
      code: 0,
      stdout:
        "Obtain your API key at https://tinypng.com/developers\n" +
        "Then save it with: tinify config --key=<key>\n",
      stderr: "",
    });
  });

  test.each([
    [["--frobnicate"], "Unknown option '--frobnicate'"],
    [[], "usage: tinify <files...>"],
    [["a.png", "--convert=tiff"], "invalid format: tiff"],
    [["a.png", "--method=cover"], "--method requires --resize"],
    [["register", "--email=a@b.c"], "Unknown option '--email'"],
    [["a.png", "--convert"], "'--convert <value>' argument missing"],
    [["version", "a.png"], "use ./version"],
  ])("%p → exit 1, `tinify: %s` on stderr, nothing on stdout", (args, message) => {
    const { code, stdout, stderr } = tinify(args);
    expect(code).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toStartWith("tinify: ");
    expect(stderr).toContain(message);
  });

  test("no API key in the environment or config → exit 1, says how to set one", () => {
    const { code, stderr } = tinify([touchFile(work, "a.png", 10)]);
    expect(code).toBe(1);
    expect(stderr).toContain("no API key found");
    expect(stderr).toContain("tinify config --key=<key>");
  });

  test("config --key saves the key in ~/.config/tinify, readable only by you", () => {
    expect(tinify(["config", "--key=abc123"])).toEqual({
      code: 0,
      stdout: "API key saved.\n",
      stderr: "",
    });
    const file = join(home, ".config", "tinify", "config.json");
    expect(JSON.parse(readFileSync(file, "utf-8"))).toEqual({ api_key: "abc123" });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  test("a dry run prints one JSON object with every result, and writes nothing", () => {
    const images = join(work, "images");
    touchFile(images, "a.png", 100);
    touchFile(images, "sub/b.jpg", 200);
    touchFile(images, "notes.txt", 5);
    const out = join(work, "out");

    const { code, stdout, stderr } = tinify([
      images,
      "--convert=webp",
      `--output=${out}`,
      "--dry-run",
    ]);

    expect(code).toBe(0);
    expect(stderr).toBe("");
    const report = JSON.parse(stdout);
    expect(report.dryRun).toBe(true);
    expect(report.results.map((r: { outputPath: string }) => r.outputPath).toSorted()).toEqual([
      join(out, "a.webp"),
      join(out, "sub", "b.webp"),
    ]);
    expect(existsSync(out)).toBe(false);
  });

  test("missing and unsupported inputs are warned about; with no image left, exit 1", () => {
    const { code, stdout, stderr } = tinify([join(work, "nope.png"), touchFile(work, "a.txt")]);
    expect(code).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain("not found");
    expect(stderr).toContain("unsupported format");
    expect(stderr).toContain("no valid image files found");
  });

  test("--output naming a file is refused, and the file is left alone", () => {
    const out = join(work, "out.txt");
    writeFileSync(out, "keep me");
    const { code, stderr } = tinify([touchFile(work, "a.png", 10), `--output=${out}`, "--dry-run"]);
    expect(code).toBe(1);
    expect(stderr).toContain("is a file, not a folder");
    expect(readFileSync(out, "utf-8")).toBe("keep me");
  });

  test("S3 output without AWS keys is refused", () => {
    const { code, stderr } = tinify([
      touchFile(work, "a.png", 10),
      "--output=s3://bucket/x/",
      "--dry-run",
    ]);
    expect(code).toBe(1);
    expect(stderr).toContain("AWS_ACCESS_KEY_ID");
  });

  test("S3 output to one exact key with several files is refused", () => {
    const files = [touchFile(work, "a.png", 10), touchFile(work, "b.png", 10)];
    const { code, stderr } = tinify([...files, "--output=s3://bucket/hero.png", "--dry-run"], AWS);
    expect(code).toBe(1);
    expect(stderr).toContain("no trailing slash");
  });

  test("a dry run into an S3 folder lists the keys it would write", () => {
    const { code, stdout } = tinify(
      [touchFile(work, "a.png", 10), "--output=s3://bucket/assets/", "--convert=avif", "--dry-run"],
      AWS,
    );
    expect(code).toBe(0);
    expect(JSON.parse(stdout).results[0].outputPath).toBe("s3://bucket/assets/a.avif");
  });
});
