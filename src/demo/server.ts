import { realpathSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import {
  isValidEmailTriageInput,
  triageEmailBaseline,
  triageEmailCandidate,
} from "./triage.js";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 8787;
const MAX_BODY_BYTES = 1_048_576;

export interface DemoServerOptions {
  readonly host?: string;
  readonly port?: number;
}

export interface DemoServerHandle {
  readonly host: string;
  readonly port: number;
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
}

function sendJson(
  response: ServerResponse,
  statusCode: number,
  payload: unknown,
): void {
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of request) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    totalBytes += buffer.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new Error("Request body exceeds 1 MiB limit");
    }
    chunks.push(buffer);
  }

  const text = Buffer.concat(chunks).toString("utf8");
  return JSON.parse(text);
}

function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
): void {
  const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;

  if (request.method === "GET" && pathname === "/health") {
    sendJson(response, 200, {
      status: "ok",
      routes: ["/baseline", "/candidate"],
    });
    return;
  }

  if (pathname !== "/baseline" && pathname !== "/candidate") {
    sendJson(response, 404, { error: `Unknown route: ${pathname}` });
    return;
  }

  if (request.method !== "POST") {
    sendJson(response, 405, { error: "Method not allowed; use POST" });
    return;
  }

  readJsonBody(request)
    .then((parsed) => {
      if (!isValidEmailTriageInput(parsed)) {
        sendJson(response, 400, {
          error:
            'Request body must be a JSON object with string "subject" and "body" fields',
        });
        return;
      }

      const result =
        pathname === "/candidate"
          ? triageEmailCandidate(parsed)
          : triageEmailBaseline(parsed);
      sendJson(response, 200, result);
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(response, 400, { error: `Invalid request JSON: ${message}` });
    });
}

export async function startDemoServer(
  options: DemoServerOptions = {},
): Promise<DemoServerHandle> {
  const host = options.host ?? DEFAULT_HOST;
  const requestedPort = options.port ?? DEFAULT_PORT;

  const server: Server = createServer(handleRequest);

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(requestedPort, host, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const address = server.address() as AddressInfo | null;
  if (address === null) {
    throw new Error("Demo server failed to obtain a bound network address");
  }

  const boundPort = address.port;
  const baseUrl = `http://${host}:${boundPort}`;

  return {
    host,
    port: boundPort,
    baseUrl,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolveClose, rejectClose) => {
        server.close((error) => {
          if (error) {
            rejectClose(error);
          } else {
            resolveClose();
          }
        });
      });
    },
  };
}

function isDirectExecution(): boolean {
  const invokedPath = process.argv[1];
  if (invokedPath === undefined) {
    return false;
  }
  try {
    return realpathSync(invokedPath) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

function parsePortFromCli(): number {
  const portFlagIndex = process.argv.indexOf("--port");
  if (portFlagIndex !== -1) {
    const raw = process.argv[portFlagIndex + 1];
    if (raw === undefined || !/^[0-9]+$/.test(raw)) {
      throw new Error(`Invalid --port value: ${JSON.stringify(raw)}`);
    }
    return Number(raw);
  }

  const envPort = process.env["PORT"];
  if (envPort !== undefined && envPort.length > 0) {
    if (!/^[0-9]+$/.test(envPort)) {
      throw new Error(`Invalid PORT environment variable: ${JSON.stringify(envPort)}`);
    }
    return Number(envPort);
  }

  return DEFAULT_PORT;
}

if (isDirectExecution()) {
  const port = parsePortFromCli();
  startDemoServer({ host: DEFAULT_HOST, port })
    .then((handle) => {
      process.stdout.write(
        `WorkflowBench demo server listening on ${handle.baseUrl}\n` +
          `  POST ${handle.baseUrl}/baseline\n` +
          `  POST ${handle.baseUrl}/candidate\n` +
          `  GET  ${handle.baseUrl}/health\n`,
      );

      const shutdown = (): void => {
        handle
          .close()
          .then(() => {
            process.exit(0);
          })
          .catch(() => {
            process.exit(1);
          });
      };

      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`Failed to start demo server: ${message}\n`);
      process.exit(1);
    });
}
