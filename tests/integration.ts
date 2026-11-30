/**
 * Integration tests: the npm package (on Node) against the real Tinify API. Not part of
 * `bun test`; run them with `bun run test:integration`. They need TINIFY_KEY (Bun reads
 * .env) and spend about 8 compressions per run: a resize or a conversion is billed as one
 * more compression.
 */
import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { chmodSync, chownSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { deflateSync } from "node:zlib";

import { builtCli, runCli } from "./e2e/harness";
import { cleanDir, tempDir } from "./helpers";

const KEY = process.env.TINIFY_KEY;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let npm: string;
let work: string;

beforeAll(() => {
  if (!KEY) throw new Error("TINIFY_KEY is not set. Put it in .env or the environment.");
  npm = builtCli().npm;
}, 180_000);

beforeEach(() => {
  work = tempDir();
});
afterEach(() => cleanDir(work));

function tinify(args: string[], env: Record<string, string> = {}) {
  return runCli(npm, args, {
    cwd: work,
    home: work,
    env: { TINIFY_API_KEY: KEY!, ...env },
    timeoutMs: 60_000,
  });
}

function image(name: string): string {
  const path = join(work, name);
  writeTestPng(path);
  return path;
}

/** A group this user is in besides the one new files get. */
const otherGroup = process.getgroups?.().find((g) => g !== process.getegid?.());

test("a wrong key is rejected before anything is uploaded", async () => {
  const path = image("photo.png");
  const before = readFileSync(path);

  const { code, stdout, stderr } = await tinify([path], { TINIFY_API_KEY: "not-a-real-key" });

  expect(code).toBe(1);
  expect(stdout).toBe("");
  expect(stderr).toContain("API key rejected by Tinify");
  expect(readFileSync(path)).toEqual(before);
}, 30_000);

test("compresses in place, keeping permissions, owner and group", async () => {
  const path = image("photo.png");
  chmodSync(path, 0o640);
  if (otherGroup !== undefined) chownSync(path, process.getuid!(), otherGroup);
  const { gid } = statSync(path);

  const { code, stdout } = await tinify([path]);

  expect(code).toBe(0);
  const [result] = JSON.parse(stdout).results;
  expect(result.output.type).toBe("image/png");
  expect(result.output.size).toBeLessThan(result.input.size);
  expect(statSync(path).size).toBe(result.output.size);
  expect(statSync(path).mode & 0o777).toBe(0o640);
  expect(statSync(path).gid).toBe(gid);
}, 60_000);

test("--convert=webp --output writes a WebP into the folder; the original stays", async () => {
  const path = image("photo.png");
  const before = readFileSync(path);
  const out = join(work, "out");

  const { code, stdout } = await tinify([path, "--convert=webp", `--output=${out}`]);

  expect(code).toBe(0);
  const [result] = JSON.parse(stdout).results;
  expect(result).toMatchObject({ outputPath: join(out, "photo.webp") });
  expect(result.output.type).toBe("image/webp");
  const webp = readFileSync(join(out, "photo.webp"));
  expect(webp.subarray(0, 4).toString("latin1")).toBe("RIFF");
  expect(webp.subarray(8, 12).toString("latin1")).toBe("WEBP");
  expect(readFileSync(path)).toEqual(before);
}, 60_000);

test("--output naming a file is refused before anything is uploaded", async () => {
  const out = join(work, "out.txt");
  writeFileSync(out, "keep me");

  const { code, stderr } = await tinify([image("photo.png"), `--output=${out}`]);

  expect(code).toBe(1);
  expect(stderr).toContain("is a file, not a folder");
  expect(readFileSync(out, "utf-8")).toBe("keep me");
}, 30_000);

test.skipIf(process.getuid?.() === 0)(
  "a write-protected image is refused before its upload, and left unchanged",
  async () => {
    const path = image("photo.png");
    chmodSync(path, 0o444);
    const before = readFileSync(path);

    const { code, stdout } = await tinify([path]);

    expect(code).toBe(1);
    const { results, failures } = JSON.parse(stdout);
    expect(results).toEqual([]);
    expect(failures[0].message).toContain("is not writable");
    expect(readFileSync(path)).toEqual(before);
  },
  30_000,
);

test("S3 with keys AWS doesn't know: Tinify refuses the first store and the run stops", async () => {
  const files = [image("a.png"), image("b.png")];

  const { code, stdout, stderr } = await tinify(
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

test("--resize=64x --output writes the resized image", async () => {
  const path = image("photo.png");
  const out = join(work, "out");

  const { code, stdout } = await tinify([path, "--resize=64x", `--output=${out}`]);

  expect(code).toBe(0);
  const [result] = JSON.parse(stdout).results;
  expect(result.output.width).toBe(64);
  expect(readFileSync(result.outputPath).subarray(0, 8)).toEqual(PNG_SIGNATURE);
}, 60_000);

test("--convert=best names the file after the format Tinify picked", async () => {
  const path = image("photo.png");
  const before = readFileSync(path);
  const out = join(work, "out");

  const { code, stdout } = await tinify([path, "--convert=best", `--output=${out}`]);

  expect(code).toBe(0);
  const [result] = JSON.parse(stdout).results;
  expect(extname(result.outputPath)).toBe(`.${result.output.type.split("/")[1]}`);
  expect(existsSync(result.outputPath)).toBe(true);
  expect(readFileSync(path)).toEqual(before);
}, 60_000);

function crc32(data: Uint8Array): number {
  let crc = ~0;
  for (const byte of data) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/**
 * Writes a colourful truecolor PNG that Tinify can make much smaller: lots of colours
 * in 24 bits per pixel, which a palette represents in 8.
 */
function writeTestPng(path: string, size = 128): void {
  const rows: Buffer[] = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3); // filter byte 0, then RGB
    for (let x = 0; x < size; x++) {
      row[1 + x * 3] = (x * 2) & 0xff;
      row[2 + x * 3] = (y * 2) & 0xff;
      row[3 + x * 3] = ((x * y) ^ (x + y)) & 0xff;
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type: truecolor
  writeFileSync(
    path,
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(Buffer.concat(rows))),
      chunk("IEND", new Uint8Array()),
    ]),
  );
}
