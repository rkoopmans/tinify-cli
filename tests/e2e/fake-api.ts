/**
 * A fake Tinify API over HTTPS, for the e2e tests. The CLI is pointed at it with
 * TINIFY_API_ENDPOINT and trusts its test certificate through NODE_EXTRA_CA_CERTS.
 */
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

export const ACCEPTED_KEY = "e2e-accepted-key";
export const REJECTED_KEY = "e2e-rejected-key";

const FIXTURES = join(import.meta.dir, "fixtures");
export const CERT_PATH = join(FIXTURES, "localhost.crt");
const KEY_PATH = join(FIXTURES, "localhost.key");

export interface FakeRequest {
  method: string;
  path: string;
  key: string | undefined;
  bodySize: number;
  json: unknown;
  inputId: string | undefined;
}

export interface FakeApi {
  readonly url: string;
  readonly requests: readonly FakeRequest[];
  reset(): void;
  close(): Promise<void>;
}

/** The key from `Authorization: Basic base64("api:<key>")`. */
function keyOf(req: IncomingMessage): string | undefined {
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Basic ")) return undefined;
  const decoded = Buffer.from(auth.slice(6), "base64").toString("utf8");
  return decoded.startsWith("api:") ? decoded.slice(4) : undefined;
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(text),
  });
  res.end(text);
}

function parseJson(body: Buffer, req: IncomingMessage): unknown {
  if (!req.headers["content-type"]?.includes("application/json")) return undefined;
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    return undefined;
  }
}

export async function startFakeApi(): Promise<FakeApi> {
  const requests: FakeRequest[] = [];

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req);
    const key = keyOf(req);
    const record: FakeRequest = {
      method: req.method ?? "",
      path: req.url ?? "",
      key,
      bodySize: body.length,
      json: parseJson(body, req),
      inputId: undefined,
    };
    requests.push(record);

    if (record.method === "POST" && record.path === "/shrink" && body.length === 0) {
      // The key check (tinify.validate): the real API answers an accepted key's empty
      // upload with 400 InputMissing, which the client counts as valid.
      if (key === REJECTED_KEY) {
        sendJson(res, 401, { error: "Unauthorized", message: "Credentials are invalid" });
      } else {
        sendJson(res, 400, { error: "InputMissing", message: "Input file is empty" });
      }
      return;
    }
    sendJson(res, 404, {
      error: "NotFound",
      message: `no fake for ${record.method} ${record.path}`,
    });
  }

  const server: Server = createServer(
    { key: readFileSync(KEY_PATH), cert: readFileSync(CERT_PATH) },
    (req, res) => {
      handle(req, res).catch((err: unknown) => {
        if (!res.headersSent) sendJson(res, 500, { error: "FakeError", message: String(err) });
        else res.destroy();
      });
    },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `https://127.0.0.1:${port}`,
    requests,
    reset() {
      requests.length = 0;
    },
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}
