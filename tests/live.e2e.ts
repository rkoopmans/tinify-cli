/**
 * Live tests: the npm package (on Node), and the Bun binary where it matters, against
 * the real Tinify API. Not part of `bun test`; run them with `bun run test:live`. They
 * need TINIFY_KEY (Bun reads .env) and spend up to 16 compressions per run.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { chmodSync, chownSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { type BuiltCli, buildCli, runCli, startCli, writeTestPng } from "./cli-harness";
import { cleanDir, tempDir } from "./helpers";

const KEY = process.env.TINIFY_KEY;

let built: BuiltCli;
let work: string;

beforeAll(() => {
  if (!KEY) throw new Error("TINIFY_KEY is not set. Put it in .env or the environment.");
  built = buildCli();
}, 120_000);
afterAll(() => built && cleanDir(built.dir));

beforeEach(() => {
  work = tempDir();
});
afterEach(() => cleanDir(work));

function tinify(args: string[], env: Record<string, string> = {}) {
  return runCli(built.nodeBin, args, {
    cwd: work,
    home: work,
    env: { TINIFY_API_KEY: KEY!, ...env },
  });
}

function image(name: string): string {
  const path = join(work, name);
  writeTestPng(path);
  return path;
}

/** A group this user is in besides the one new files get. */
const otherGroup = process.getgroups?.().find((g) => g !== process.getegid?.());

test("a wrong key is rejected before anything is uploaded", () => {
  const path = image("photo.png");
  const before = readFileSync(path);

  const { code, stdout, stderr } = tinify([path], { TINIFY_API_KEY: "not-a-real-key" });

  expect(code).toBe(1);
  expect(stdout).toBe("");
  expect(stderr).toContain("API key rejected by Tinify");
  expect(readFileSync(path)).toEqual(before);
}, 30_000);

test("compresses in place, keeping permissions, owner and group", () => {
  const path = image("photo.png");
  chmodSync(path, 0o640);
  if (otherGroup !== undefined) chownSync(path, process.getuid!(), otherGroup);
  const { gid } = statSync(path);

  const { code, stdout } = tinify([path]);

  expect(code).toBe(0);
  const [result] = JSON.parse(stdout).results;
  expect(result.output.type).toBe("image/png");
  expect(result.output.size).toBeLessThan(result.input.size);
  expect(statSync(path).size).toBe(result.output.size);
  expect(statSync(path).mode & 0o777).toBe(0o640);
  expect(statSync(path).gid).toBe(gid);
}, 60_000);

test("--convert=webp --output writes a WebP into the folder; the original stays", () => {
  const path = image("photo.png");
  const before = readFileSync(path);
  const out = join(work, "out");

  const { code, stdout } = tinify([path, "--convert=webp", `--output=${out}`]);

  expect(code).toBe(0);
  const [result] = JSON.parse(stdout).results;
  expect(result).toMatchObject({ outputPath: join(out, "photo.webp") });
  expect(result.output.type).toBe("image/webp");
  const webp = readFileSync(join(out, "photo.webp"));
  expect(webp.subarray(0, 4).toString("latin1")).toBe("RIFF");
  expect(webp.subarray(8, 12).toString("latin1")).toBe("WEBP");
  expect(readFileSync(path)).toEqual(before);
}, 60_000);

test("--output naming a file is refused before anything is uploaded", () => {
  const out = join(work, "out.txt");
  writeFileSync(out, "keep me");

  const { code, stderr } = tinify([image("photo.png"), `--output=${out}`]);

  expect(code).toBe(1);
  expect(stderr).toContain("is a file, not a folder");
  expect(readFileSync(out, "utf-8")).toBe("keep me");
}, 30_000);

test.skipIf(process.getuid?.() === 0)(
  "a write-protected image is refused before its upload, and left unchanged",
  () => {
    const path = image("photo.png");
    chmodSync(path, 0o444);
    const before = readFileSync(path);

    const { code, stdout } = tinify([path]);

    expect(code).toBe(1);
    const { results, failures } = JSON.parse(stdout);
    expect(results).toEqual([]);
    expect(failures[0].message).toContain("is not writable");
    expect(readFileSync(path)).toEqual(before);
  },
  30_000,
);

test("S3 with keys AWS doesn't know: Tinify refuses the first store and the run stops", () => {
  const files = [image("a.png"), image("b.png")];

  const { code, stdout, stderr } = tinify(
    [...files, `--output=s3://tinify-cli-live-test-${crypto.randomUUID()}/x/`],
    { AWS_ACCESS_KEY_ID: "AKIAIOSFODNN7EXAMPLE", AWS_SECRET_ACCESS_KEY: "not-a-real-secret" },
  );

  expect(code).toBe(1);
  const { results, failures } = JSON.parse(stdout);
  expect(results).toEqual([]);
  expect(failures).toHaveLength(2);
  expect(failures[0].message).toContain("AWS S3"); // Tinify's reason
  expect(failures[1].message).toStartWith("not processed: first S3 upload failed");
  expect(stderr).toContain("1 file(s) not processed");
}, 60_000);

/** A PNG's last 8 bytes: the IEND chunk's type and CRC. */
const IEND = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

test.each([
  ["SIGINT", "nodeBin"],
  ["SIGTERM", "nodeBin"],
  ["SIGINT", "bunBinary"],
] as const)(
  "%s during a run (%s): stops at once; every image is untouched or completely written",
  async (signal, bin) => {
    const paths = ["a", "b", "c", "d", "e", "f"].map((name) => image(`${name}.png`));
    const originals = paths.map((path) => readFileSync(path));
    const changed = () => paths.some((path, i) => !readFileSync(path).equals(originals[i]!));

    const proc = startCli(built[bin], paths, {
      cwd: work,
      home: work,
      env: { TINIFY_API_KEY: KEY! },
    });
    try {
      // Stop the run as soon as the first result is being written.
      const deadline = Date.now() + 30_000;
      while (!changed()) {
        if (proc.exitCode !== null || Date.now() > deadline) {
          throw new Error(`no image was written: ${await new Response(proc.stderr).text()}`);
        }
        await Bun.sleep(10);
      }
      proc.kill(signal);
      await proc.exited;
    } finally {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
    }

    expect(proc.signalCode).toBe(signal); // killed by the signal, so a shell loop stops too
    // stdout holds one complete JSON object, written before the process ended.
    const { results, failures } = JSON.parse(await new Response(proc.stdout).text());
    expect(
      failures.some((f: { message: string }) => f.message === "not processed: interrupted"),
    ).toBe(true);
    const sizes = new Map<string, number>(
      results.map((r: { path: string; output: { size: number } }) => [
        basename(r.path),
        r.output.size,
      ]),
    );
    for (const [i, path] of paths.entries()) {
      const bytes = readFileSync(path);
      if (bytes.equals(originals[i]!)) continue; // untouched
      // Completely written: the size the JSON reports, ending with the PNG's last chunk.
      expect(bytes.length).toBe(sizes.get(basename(path))!);
      expect(bytes.subarray(-8)).toEqual(IEND);
    }
  },
  60_000,
);
