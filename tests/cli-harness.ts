/**
 * Builds the CLI the way a release does and runs it as a separate process, for the
 * integration tests (cli.test.ts) and the live API tests (live.e2e.ts).
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import pkg from "../package.json";

const ROOT = join(import.meta.dir, "..");

export interface BuiltCli {
  /** The compiled Bun binary, from `make build`. */
  bunBinary: string;
  /** The `tinify` command npm installs from the `make npm` tarball. It runs on Node. */
  nodeBin: string;
  /** Temp folder holding the npm install; remove it when done. */
  dir: string;
}

function exec(cmd: string[], cwd: string): void {
  const result = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(`${cmd.join(" ")} failed (${result.exitCode}):\n${result.stderr.toString()}`);
  }
}

/**
 * Runs `make build npm` in the repo (into its git-ignored dist/: `npm pack` packs the
 * dist/tinify.mjs that package.json names), then installs the packed tarball into a
 * temp prefix, as `npm install -g @tinify/cli` would. Needs make, node and npm, and the
 * npm registry: npm installs the package's dependencies from it, as it does for users.
 */
export function buildCli(): BuiltCli {
  for (const tool of ["make", "node", "npm"]) {
    if (!Bun.which(tool)) throw new Error(`the integration tests need ${tool} on PATH`);
  }
  exec(["make", "build", "npm"], ROOT);
  const dir = mkdtempSync(join(tmpdir(), "tinify-cli-install-"));
  const tarball = join(ROOT, "dist", "npm", `tinify-cli-${pkg.version}.tgz`);
  exec(["npm", "install", "--global", "--prefix", dir, "--no-audit", "--no-fund", tarball], dir);
  return { bunBinary: join(ROOT, "dist", "tinify"), nodeBin: join(dir, "bin", "tinify"), dir };
}

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

interface CliOptions {
  cwd: string;
  home: string;
  env?: Record<string, string>;
}

/**
 * Runs the CLI with only PATH and HOME set: no API key, no AWS keys, no config file
 * unless `home` holds one. stdout is a pipe, so the CLI prints JSON.
 */
export function runCli(
  bin: string,
  args: string[],
  { cwd, home, env = {} }: CliOptions,
): CliResult {
  const result = Bun.spawnSync([bin, ...args], {
    cwd,
    env: { PATH: process.env.PATH ?? "", HOME: home, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode ?? -1,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

/**
 * Like runCli, but the CLI's stdout is a real pipe, as in `tinify … | jq`. runCli's isn't:
 * Bun.spawnSync hands the CLI a file (a memfd), which never fills up. The exit code is
 * the CLI's, not cat's. Needs bash.
 */
export function runCliPiped(bin: string, args: string[], options: CliOptions): CliResult {
  const script = '"$@" | cat; exit "${PIPESTATUS[0]}"';
  return runCli("bash", ["-c", script, "bash", bin, ...args], options);
}

/** Like runCli, but returns the running process at once, its stdout and stderr piped. */
export function startCli(
  bin: string,
  args: string[],
  { cwd, home, env = {} }: CliOptions,
): Bun.Subprocess<"ignore", "pipe", "pipe"> {
  return Bun.spawn([bin, ...args], {
    cwd,
    env: { PATH: process.env.PATH ?? "", HOME: home, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
}

/**
 * Like startCli, but the CLI's stdout is a real pipe into `reader`, a shell command, as
 * in `tinify … | jq`; what `reader` prints is the process's stdout. The process is the
 * CLI itself (bash execs it), so its pid and signalCode are the CLI's. Needs bash.
 */
export function startCliPiped(
  bin: string,
  args: string[],
  { cwd, home, env = {} }: CliOptions,
  reader = "cat",
): Bun.Subprocess<"ignore", "pipe", "pipe"> {
  return Bun.spawn(["bash", "-c", `exec "$@" > >(${reader})`, "bash", bin, ...args], {
    cwd,
    env: { PATH: process.env.PATH ?? "", HOME: home, ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
}

/** Resolves once `condition()` holds, checking every 10 ms; rejects after `ms`. */
export async function until(condition: () => boolean, ms: number, what: string): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await Bun.sleep(10);
  }
}

/** Whether `proc` ends within `ms`. */
export function endsWithin(proc: Bun.Subprocess, ms: number): Promise<boolean> {
  return Promise.race([proc.exited.then(() => true), Bun.sleep(ms).then(() => false)]);
}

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
export function writeTestPng(path: string, size = 128): void {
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
