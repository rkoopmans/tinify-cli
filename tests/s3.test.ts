import { describe, test, expect } from "bun:test";
import { preflightS3, s3Credentials } from "../src/s3";

const creds = { accessKeyId: "AKID", secretAccessKey: "SECRET", region: "us-east-1" };
const s3Error = (code: string) => Object.assign(new Error(`${code} message`), { code });

describe("preflightS3", () => {
  test("bad keys / bucket / region → throws with the AWS code", async () => {
    for (const code of ["InvalidAccessKeyId", "SignatureDoesNotMatch", "NoSuchBucket", "PermanentRedirect", "AuthorizationHeaderMalformed"]) {
      await expect(preflightS3("bucket", creds, async () => { throw s3Error(code); })).rejects.toThrow(code);
    }
  });

  test("AccessDenied passes — a put-only role cannot list, but its creds are valid", async () => {
    await preflightS3("bucket", creds, async () => { throw s3Error("AccessDenied"); });
  });

  test("unknown errors pass — the preflight must never block a working upload", async () => {
    await preflightS3("bucket", creds, async () => { throw new Error("network down"); });
  });

  test("successful list passes", async () => {
    await preflightS3("bucket", creds, async () => ({}));
  });
});

describe("s3Credentials", () => {
  test("reads env, region defaults to us-east-1", () => {
    expect(s3Credentials({ AWS_ACCESS_KEY_ID: "A", AWS_SECRET_ACCESS_KEY: "S" }))
      .toEqual({ accessKeyId: "A", secretAccessKey: "S", region: "us-east-1" });
  });

  test("missing keys → throws naming the env vars", () => {
    expect(() => s3Credentials({})).toThrow("AWS_ACCESS_KEY_ID");
  });
});
