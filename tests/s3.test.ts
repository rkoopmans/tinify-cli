import { describe, expect, test } from "bun:test";

import { CliError } from "../src/errors";
import { preflightS3, s3Credentials } from "../src/s3";

const creds = { accessKeyId: "AKID", secretAccessKey: "SECRET", region: "us-east-1" };
const s3Error = (code: string) => Object.assign(new Error(`${code} message`), { code });

describe("preflightS3", () => {
  test.each([
    "InvalidAccessKeyId",
    "SignatureDoesNotMatch",
    "NoSuchBucket",
    "PermanentRedirect",
    "AuthorizationHeaderMalformed",
  ])("%s (bad keys / bucket / region) → CliError naming the code", async (code) => {
    const run = preflightS3("bucket", creds, async () => {
      throw s3Error(code);
    });
    await expect(run).rejects.toThrow(CliError);
    await expect(run).rejects.toThrow(code);
  });

  test("AccessDenied passes — a put-only role cannot list, but its creds are valid", async () => {
    await preflightS3("bucket", creds, async () => {
      throw s3Error("AccessDenied");
    });
  });

  test("unknown errors pass — the preflight must never block a working upload", async () => {
    await preflightS3("bucket", creds, async () => {
      throw new Error("network down");
    });
  });

  test("successful list passes", async () => {
    await preflightS3("bucket", creds, async () => ({}));
  });
});

describe("s3Credentials", () => {
  test("reads env, region defaults to us-east-1", () => {
    expect(s3Credentials({ AWS_ACCESS_KEY_ID: "A", AWS_SECRET_ACCESS_KEY: "S" })).toEqual({
      accessKeyId: "A",
      secretAccessKey: "S",
      region: "us-east-1",
    });
  });

  test("missing keys → CliError naming the env vars", () => {
    expect(() => s3Credentials({})).toThrow(CliError);
    expect(() => s3Credentials({})).toThrow("AWS_ACCESS_KEY_ID");
  });
});
