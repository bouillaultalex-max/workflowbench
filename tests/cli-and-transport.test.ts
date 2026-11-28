import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  access,
  link,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, it } from "node:test";
import { startDemoServer } from "../src/demo/server.js";
import type { BenchmarkReport } from "../src/types.js";

const CLI_ENTRY = resolve("dist/cli.js");

interface CliExecutionResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface TestServerHandle {
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
}

const cleanupCallbacks: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanupCallbacks.length > 0) {
    const cleanup = cleanupCallbacks.pop();
    if (cleanup !== undefined) {
      await cleanup();
    }
  }
});

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "workflowbench-test-"));
  cleanupCallbacks.push(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function startTestServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<TestServerHandle> {
  const server: Server = createServer(handler);
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const address = server.address() as AddressInfo;
  const handle: TestServerHandle = {
    baseUrl: `http://127.0.0.1:${address.port}`,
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

  cleanupCallbacks.push(handle.close);
  return handle;
}

function runCliSubprocess(args: readonly string[]): Promise<CliExecutionResult> {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.once("error", rejectRun);
    child.once("close", (code, signal) => {
      if (signal !== null) {
        rejectRun(new Error(`CLI terminated by signal ${signal}`));
        return;
      }
      resolveRun({
        exitCode: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

describe("CLI end-to-end behavior", () => {
  it("runs the smoke demo with exit code 1, writes the report, and prints failure details", async () => {
    const demoServer = await startDemoServer({ host: "127.0.0.1", port: 0 });
    cleanupCallbacks.push(demoServer.close);

    const tempDir = await createTempDir();
    const reportPath = join(tempDir, "nested", "baseline.json");

    const result = await runCliSubprocess([
      "run",
      "--suite",
      "examples/smoke.json",
      "--url",
      `${demoServer.baseUrl}/baseline`,
      "--report",
      reportPath,
    ]);

    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, /\[PASS\] shipping-with-order-id/);
    assert.match(result.stdout, /\[PASS\] no-order-reference/);
    assert.match(result.stdout, /\[FAIL\] billing-refund-duplicate-charge/);
    assert.match(
      result.stdout,
      /equals \/category: expected "billing", observed "shipping"/,
    );
    assert.match(result.stdout, /Summary: 2 passed, 1 failed, 0 errors/);

    const report = JSON.parse(
      await readFile(reportPath, "utf8"),
    ) as BenchmarkReport;

    assert.equal(report.version, 1);
    assert.equal(report.suite.path, "examples/smoke.json");
    assert.equal(report.target.url, `${demoServer.baseUrl}/baseline`);
    assert.equal(report.summary.total, 3);
    assert.equal(report.summary.passed, 2);
    assert.equal(report.summary.failed, 1);
    assert.equal(report.summary.error, 0);
    assert.deepEqual(
      report.cases.map((c) => [c.id, c.status]),
      [
        ["shipping-with-order-id", "passed"],
        ["no-order-reference", "passed"],
        ["billing-refund-duplicate-charge", "failed"],
      ],
    );

    const noOrderCase = report.cases[1];
    assert.equal(noOrderCase?.assertions[1]?.type, "absent");
    assert.deepEqual(noOrderCase?.assertions[1]?.actual, { present: false });

    const failedCase = report.cases[2];
    const categoryAssertion = failedCase?.assertions[0];
    assert.equal(categoryAssertion?.type, "equals");
    assert.equal(categoryAssertion?.path, "/category");
    assert.equal(categoryAssertion?.passed, false);
    assert.equal(categoryAssertion?.expected, "billing");
    assert.deepEqual(categoryAssertion?.actual, {
      present: true,
      value: "shipping",
    });
  });

  it("distinguishes null from absent in HTTP responses and exits 0 when all cases pass", async () => {
    const server = await startTestServer((req, res) => {
      readRequestBody(req)
        .then((raw) => {
          const parsed = JSON.parse(raw) as { mode: string };
          const payload =
            parsed.mode === "with-null"
              ? { orderId: null, category: "shipping" }
              : { category: "shipping" };
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(payload));
        })
        .catch(() => {
          res.writeHead(400);
          res.end();
        });
    });

    const tempDir = await createTempDir();
    const passSuitePath = join(tempDir, "pass-null-absent.json");
    const passReportPath = join(tempDir, "pass-report.json");
    await writeFile(
      passSuitePath,
      JSON.stringify({
        version: 1,
        cases: [
          {
            id: "explicit-null",
            input: { mode: "with-null" },
            assertions: [
              { type: "equals", path: "/orderId", expected: null },
              { type: "absent", path: "/missingField" },
            ],
          },
          {
            id: "absent-field",
            input: { mode: "without-key" },
            assertions: [{ type: "absent", path: "/orderId" }],
          },
        ],
      }),
      "utf8",
    );

    const passResult = await runCliSubprocess([
      "run",
      "--suite",
      passSuitePath,
      "--url",
      `${server.baseUrl}/check`,
      "--report",
      passReportPath,
    ]);

    assert.equal(passResult.exitCode, 0);
    const passReport = JSON.parse(
      await readFile(passReportPath, "utf8"),
    ) as BenchmarkReport;
    assert.equal(passReport.summary.passed, 2);
    assert.equal(passReport.summary.failed, 0);

    const failSuitePath = join(tempDir, "fail-null-absent.json");
    const failReportPath = join(tempDir, "fail-report.json");
    await writeFile(
      failSuitePath,
      JSON.stringify({
        version: 1,
        cases: [
          {
            id: "null-is-not-absent",
            input: { mode: "with-null" },
            assertions: [{ type: "absent", path: "/orderId" }],
          },
          {
            id: "absent-is-not-null",
            input: { mode: "without-key" },
            assertions: [{ type: "equals", path: "/orderId", expected: null }],
          },
        ],
      }),
      "utf8",
    );

    const failResult = await runCliSubprocess([
      "run",
      "--suite",
      failSuitePath,
      "--url",
      `${server.baseUrl}/check`,
      "--report",
      failReportPath,
    ]);

    assert.equal(failResult.exitCode, 1);
    assert.match(
      failResult.stdout,
      /absent \/orderId: expected <absent>, observed null/,
    );
    assert.match(
      failResult.stdout,
      /equals \/orderId: expected null, observed <absent>/,
    );

    const failReport = JSON.parse(
      await readFile(failReportPath, "utf8"),
    ) as BenchmarkReport;
    const firstAssertion = failReport.cases[0]?.assertions[0];
    const secondAssertion = failReport.cases[1]?.assertions[0];
    assert.equal(firstAssertion?.type, "absent");
    assert.deepEqual(firstAssertion.actual, {
      present: true,
      value: null,
    });
    assert.equal(secondAssertion?.type, "equals");
    assert.deepEqual(secondAssertion.actual, {
      present: false,
    });
  });

  it("rejects an invalid suite with exit code 2 without sending any HTTP request", async () => {
    let requestCount = 0;
    const server = await startTestServer((_req, res) => {
      requestCount += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });

    const tempDir = await createTempDir();
    const invalidSuitePath = join(tempDir, "invalid-suite.json");
    await writeFile(
      invalidSuitePath,
      JSON.stringify({
        version: 1,
        cases: [
          {
            id: "same-id",
            input: { hello: "world" },
            assertions: [{ type: "equals", path: "/ok", expected: true }],
          },
          {
            id: "same-id",
            input: { hello: "again" },
            assertions: [{ type: "absent", path: "bad-pointer" }],
          },
        ],
      }),
      "utf8",
    );

    const result = await runCliSubprocess([
      "run",
      "--suite",
      invalidSuitePath,
      "--url",
      `${server.baseUrl}/workflow`,
    ]);

    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /Invalid suite/);
    assert.equal(requestCount, 0);
  });

  it("records HTTP errors, invalid JSON, and redirects as case errors and still executes subsequent cases", async () => {
    let redirectTargetCalled = false;
    const receivedCases: string[] = [];

    const server = await startTestServer((req, res) => {
      if (req.url === "/redirected") {
        redirectTargetCalled = true;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      readRequestBody(req)
        .then((raw) => {
          const parsed = JSON.parse(raw) as { scenario: string };
          receivedCases.push(parsed.scenario);

          if (parsed.scenario === "http-500") {
            res.writeHead(500, { "content-type": "text/plain" });
            res.end("upstream crashed");
            return;
          }

          if (parsed.scenario === "invalid-json") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end("{not valid json");
            return;
          }

          if (parsed.scenario === "redirect") {
            res.writeHead(302, { location: "/redirected" });
            res.end();
            return;
          }

          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        })
        .catch(() => {
          res.writeHead(400);
          res.end();
        });
    });

    const tempDir = await createTempDir();
    const suitePath = join(tempDir, "errors-suite.json");
    const reportPath = join(tempDir, "errors-report.json");
    await writeFile(
      suitePath,
      JSON.stringify({
        version: 1,
        cases: [
          {
            id: "http-error-case",
            input: { scenario: "http-500" },
            assertions: [{ type: "equals", path: "/ok", expected: true }],
          },
          {
            id: "invalid-json-case",
            input: { scenario: "invalid-json" },
            assertions: [{ type: "equals", path: "/ok", expected: true }],
          },
          {
            id: "redirect-case",
            input: { scenario: "redirect" },
            assertions: [{ type: "equals", path: "/ok", expected: true }],
          },
          {
            id: "subsequent-passing-case",
            input: { scenario: "ok" },
            assertions: [{ type: "equals", path: "/ok", expected: true }],
          },
        ],
      }),
      "utf8",
    );

    const result = await runCliSubprocess([
      "run",
      "--suite",
      suitePath,
      "--url",
      `${server.baseUrl}/workflow`,
      "--report",
      reportPath,
    ]);

    assert.equal(result.exitCode, 1);
    assert.equal(redirectTargetCalled, false);
    assert.deepEqual(receivedCases, [
      "http-500",
      "invalid-json",
      "redirect",
      "ok",
    ]);

    const report = JSON.parse(
      await readFile(reportPath, "utf8"),
    ) as BenchmarkReport;
    assert.equal(report.summary.total, 4);
    assert.equal(report.summary.passed, 1);
    assert.equal(report.summary.failed, 0);
    assert.equal(report.summary.error, 3);

    assert.equal(report.cases[0]?.status, "error");
    assert.equal(report.cases[0]?.error?.kind, "http_status");
    assert.equal(report.cases[0]?.httpStatus, 500);

    assert.equal(report.cases[1]?.status, "error");
    assert.equal(report.cases[1]?.error?.kind, "invalid_json");
    assert.equal(report.cases[1]?.httpStatus, 200);

    assert.equal(report.cases[2]?.status, "error");
    assert.equal(report.cases[2]?.error?.kind, "redirect");
    assert.equal(report.cases[2]?.httpStatus, 302);

    assert.equal(report.cases[3]?.status, "passed");
  });

  it("enforces per-case timeout across both response headers and body read, then continues", async () => {
    const server = await startTestServer((req, res) => {
      readRequestBody(req)
        .then((raw) => {
          const parsed = JSON.parse(raw) as { scenario: string };

          if (parsed.scenario === "slow-headers") {
            // Deliberately keep the response open past the client timeout.
            return;
          }

          if (parsed.scenario === "slow-body") {
            res.writeHead(200, { "content-type": "application/json" });
            res.write('{"partial":');
            // Deliberately do not finish the body before client timeout.
            return;
          }

          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        })
        .catch(() => {
          res.writeHead(400);
          res.end();
        });
    });

    const tempDir = await createTempDir();
    const suitePath = join(tempDir, "timeout-suite.json");
    const reportPath = join(tempDir, "timeout-report.json");
    await writeFile(
      suitePath,
      JSON.stringify({
        version: 1,
        cases: [
          {
            id: "timeout-on-headers",
            input: { scenario: "slow-headers" },
            assertions: [{ type: "equals", path: "/ok", expected: true }],
          },
          {
            id: "timeout-on-body",
            input: { scenario: "slow-body" },
            assertions: [{ type: "equals", path: "/ok", expected: true }],
          },
          {
            id: "fast-after-timeout",
            input: { scenario: "fast" },
            assertions: [{ type: "equals", path: "/ok", expected: true }],
          },
        ],
      }),
      "utf8",
    );

    const result = await runCliSubprocess([
      "run",
      "--suite",
      suitePath,
      "--url",
      `${server.baseUrl}/workflow`,
      "--timeout",
      "120",
      "--report",
      reportPath,
    ]);

    assert.equal(result.exitCode, 1);

    const report = JSON.parse(
      await readFile(reportPath, "utf8"),
    ) as BenchmarkReport;
    assert.equal(report.summary.total, 3);
    assert.equal(report.summary.passed, 1);
    assert.equal(report.summary.failed, 0);
    assert.equal(report.summary.error, 2);

    assert.equal(report.cases[0]?.status, "error");
    assert.equal(report.cases[0]?.error?.kind, "timeout");
    assert.equal(report.cases[1]?.status, "error");
    assert.equal(report.cases[1]?.error?.kind, "timeout");
    assert.equal(report.cases[2]?.status, "passed");
  });

  it("exits with code 2 on invalid URL protocol or unwritable report path", async () => {
    const badUrlResult = await runCliSubprocess([
      "run",
      "--suite",
      "examples/smoke.json",
      "--url",
      "ftp://127.0.0.1:8787/baseline",
    ]);
    assert.equal(badUrlResult.exitCode, 2);
    assert.match(badUrlResult.stderr, /Unsupported URL protocol/);

    const demoServer = await startDemoServer({ host: "127.0.0.1", port: 0 });
    cleanupCallbacks.push(demoServer.close);
    const tempDir = await createTempDir();

    // Passing an existing directory as --report causes writeFile to fail.
    const unwritableReportResult = await runCliSubprocess([
      "run",
      "--suite",
      "examples/smoke.json",
      "--url",
      `${demoServer.baseUrl}/baseline`,
      "--report",
      tempDir,
    ]);
    assert.equal(unwritableReportResult.exitCode, 2);
    assert.match(unwritableReportResult.stderr, /Failed to write report/);
  });

  it("refuses to overwrite the suite file via direct path, symlink, symlinked directory, or hard link before sending any request", async () => {
    let requestCount = 0;
    const server = await startTestServer((_req, res) => {
      requestCount += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });

    const tempDir = await createTempDir();
    const suitePath = join(tempDir, "suite.json");
    const originalContent = JSON.stringify(
      {
        version: 1,
        cases: [
          {
            id: "preserve-suite",
            input: { ping: true },
            assertions: [{ type: "equals", path: "/ok", expected: true }],
          },
        ],
      },
      null,
      2,
    );
    await writeFile(suitePath, originalContent, "utf8");

    const fileSymlink = join(tempDir, "suite-symlink.json");
    await symlink(suitePath, fileSymlink);

    const fileHardlink = join(tempDir, "suite-hardlink.json");
    await link(suitePath, fileHardlink);

    const dirSymlinkParent = await createTempDir();
    const dirSymlink = join(dirSymlinkParent, "linked-dir");
    await symlink(tempDir, dirSymlink);
    const viaLinkedDir = join(dirSymlink, "suite.json");

    const conflictingPairs: Array<[string, string]> = [
      [suitePath, suitePath],
      [suitePath, fileSymlink],
      [suitePath, fileHardlink],
      [suitePath, viaLinkedDir],
      [fileSymlink, suitePath],
    ];

    for (const [suiteArg, reportArg] of conflictingPairs) {
      const result = await runCliSubprocess([
        "run",
        "--suite",
        suiteArg,
        "--url",
        `${server.baseUrl}/workflow`,
        "--report",
        reportArg,
      ]);

      assert.equal(result.exitCode, 2);
      assert.match(result.stderr, /overwrite/i);
      assert.equal(requestCount, 0);
      assert.equal(await readFile(suitePath, "utf8"), originalContent);
    }
  });

  it("masks query parameters and fragments in stdout and report while sending the original URL, and omits redirect destinations", async () => {
    const receivedRequestUrls: string[] = [];

    const server = await startTestServer((req, res) => {
      receivedRequestUrls.push(req.url ?? "");
      readRequestBody(req)
        .then((raw) => {
          const parsed = JSON.parse(raw) as { scenario: string };
          if (parsed.scenario === "redirect") {
            res.writeHead(302, {
              location:
                "https://internal.example.test/sso/callback?secret_code=redir-999#redir-frag",
            });
            res.end();
            return;
          }

          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        })
        .catch(() => {
          res.writeHead(400);
          res.end();
        });
    });

    const tempDir = await createTempDir();
    const suitePath = join(tempDir, "url-masking-suite.json");
    const reportPath = join(tempDir, "url-masking-report.json");
    await writeFile(
      suitePath,
      JSON.stringify({
        version: 1,
        cases: [
          {
            id: "pass-with-query-url",
            input: { scenario: "ok" },
            assertions: [{ type: "equals", path: "/ok", expected: true }],
          },
          {
            id: "redirect-hides-location",
            input: { scenario: "redirect" },
            assertions: [{ type: "equals", path: "/ok", expected: true }],
          },
        ],
      }),
      "utf8",
    );

    const result = await runCliSubprocess([
      "run",
      "--suite",
      suitePath,
      "--url",
      `${server.baseUrl}/workflow?api_key=super-secret-token&env=prod#client-fragment`,
      "--report",
      reportPath,
    ]);

    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "");
    assert.deepEqual(receivedRequestUrls, [
      "/workflow?api_key=super-secret-token&env=prod",
      "/workflow?api_key=super-secret-token&env=prod",
    ]);

    const rawReportText = await readFile(reportPath, "utf8");
    const report = JSON.parse(rawReportText) as BenchmarkReport;

    assert.equal(report.target.url, `${server.baseUrl}/workflow`);
    assert.match(result.stdout, new RegExp(`Target: ${server.baseUrl}/workflow\\b`));
    assert.equal(
      report.cases[1]?.error?.message,
      "Unexpected HTTP redirect (HTTP 302)",
    );

    const sensitiveTokens = [
      "api_key",
      "super-secret-token",
      "env=prod",
      "client-fragment",
      "internal.example.test",
      "sso/callback",
      "secret_code",
      "redir-999",
      "redir-frag",
    ];
    for (const token of sensitiveTokens) {
      assert.equal(
        result.stdout.includes(token),
        false,
        `stdout leaked sensitive token ${JSON.stringify(token)}`,
      );
      assert.equal(
        rawReportText.includes(token),
        false,
        `report leaked sensitive token ${JSON.stringify(token)}`,
      );
    }
  });

  it("rejects out-of-range --timeout values with exit code 2 before any request and accepts 2147483647 ms", async () => {
    let requestCount = 0;
    const server = await startTestServer((_req, res) => {
      requestCount += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });

    const tempDir = await createTempDir();
    const suitePath = join(tempDir, "timeout-bounds-suite.json");
    await writeFile(
      suitePath,
      JSON.stringify({
        version: 1,
        cases: [
          {
            id: "quick-check",
            input: { ping: true },
            assertions: [{ type: "equals", path: "/ok", expected: true }],
          },
        ],
      }),
      "utf8",
    );

    for (const invalidTimeout of ["0", "-1", "2147483648", "999999999999"]) {
      const result = await runCliSubprocess([
        "run",
        "--suite",
        suitePath,
        "--url",
        `${server.baseUrl}/workflow`,
        `--timeout=${invalidTimeout}`,
      ]);
      assert.equal(
        result.exitCode,
        2,
        `expected exit code 2 for --timeout=${invalidTimeout}`,
      );
      assert.match(result.stderr, /--timeout/);
      assert.equal(requestCount, 0);
    }

    const maxValidResult = await runCliSubprocess([
      "run",
      "--suite",
      suitePath,
      "--url",
      `${server.baseUrl}/workflow`,
      "--timeout",
      "2147483647",
    ]);
    assert.equal(maxValidResult.exitCode, 0);
    assert.equal(maxValidResult.stderr, "");
    assert.equal(requestCount, 1);
  });

  it("rejects URLs containing username or password with exit code 2, zero requests, no report, and no leaked secrets", async () => {
    let requestCount = 0;
    const server = await startTestServer((_req, res) => {
      requestCount += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });

    const tempDir = await createTempDir();
    const suitePath = join(tempDir, "creds-suite.json");
    await writeFile(
      suitePath,
      JSON.stringify({
        version: 1,
        cases: [
          {
            id: "never-sent",
            input: { ping: true },
            assertions: [{ type: "equals", path: "/ok", expected: true }],
          },
        ],
      }),
      "utf8",
    );

    const parsedBase = new URL(server.baseUrl);
    const hostPort = parsedBase.host;
    const credentialCases = [
      `http://fake-user:fake-pass@${hostPort}/secret-path?api_key=query-secret#frag-secret`,
      `http://only-user@${hostPort}/secret-path?api_key=query-secret#frag-secret`,
      `http://:only-pass@${hostPort}/secret-path?api_key=query-secret#frag-secret`,
    ];

    for (let i = 0; i < credentialCases.length; i += 1) {
      const reportPath = join(tempDir, `creds-report-${i}.json`);
      const result = await runCliSubprocess([
        "run",
        "--suite",
        suitePath,
        "--url",
        credentialCases[i]!,
        "--report",
        reportPath,
      ]);

      assert.equal(result.exitCode, 2);
      assert.equal(requestCount, 0);
      await assert.rejects(() => access(reportPath));
      assert.match(
        result.stderr,
        /Target URL must not include embedded credentials/,
      );

      const combinedOutput = `${result.stdout}\n${result.stderr}`;
      const sensitiveTokens = [
        "fake-user",
        "fake-pass",
        "only-user",
        "only-pass",
        "secret-path",
        "api_key",
        "query-secret",
        "frag-secret",
        hostPort,
      ];
      for (const token of sensitiveTokens) {
        assert.equal(
          combinedOutput.includes(token),
          false,
          `CLI output leaked sensitive token ${JSON.stringify(token)}`,
        );
      }
    }
  });
});
