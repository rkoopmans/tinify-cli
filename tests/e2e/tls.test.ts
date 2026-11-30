/**
 * The CLI reaches the fake Tinify API only because the tests make it trust the fake's
 * test certificate (NODE_EXTRA_CA_CERTS), and only over HTTPS. Every other e2e test
 * depends on this, on every OS and for both builds.
 */
import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";

import { REJECTED_KEY } from "./fake-api";
import { BUILDS } from "./harness";
import { useE2E } from "./setup";

describe.each(BUILDS)("%s", (build) => {
  const e = useE2E(build);

  test("with the test certificate the CLI reaches the fake: a rejected key is reported", async () => {
    const s = e().sandbox();
    writeFileSync(s.path("a.png"), "x");
    const r = await s.tinify([s.path("a.png")], { TINIFY_API_KEY: REJECTED_KEY });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("API key rejected by Tinify");
  });

  test("without it, the CLI refuses the fake's certificate", async () => {
    const s = e().sandbox();
    writeFileSync(s.path("a.png"), "x");
    const r = await s.tinify([s.path("a.png")], { NODE_EXTRA_CA_CERTS: undefined });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("could not validate the API key");
    expect(r.stderr).toMatch(/self.signed certificate/i);
  });

  test("an endpoint that isn't https is refused before anything else", async () => {
    const s = e().sandbox();
    const r = await s.tinify(["--version"], { TINIFY_API_ENDPOINT: "http://127.0.0.1:1" });
    expect(r).toEqual({
      code: 1,
      stdout: "",
      stderr: expect.stringContaining("must be an https:// URL"),
    });
  });
});
