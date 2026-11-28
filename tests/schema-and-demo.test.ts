import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, it } from "node:test";
import { startDemoServer } from "../src/demo/server.js";
import { evaluateAssertions } from "../src/engine/assertions.js";
import { SuiteValidationError, validateSuite } from "../src/engine/suite.js";
import type { BenchmarkReport, JsonObject, Suite } from "../src/types.js";

const CLI_ENTRY = resolve("dist/cli.js");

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
  const dir = await mkdtemp(join(tmpdir(), "workflowbench-lot2-"));
  cleanupCallbacks.push(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function runCliSubprocess(args: readonly string[]): Promise<{
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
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

describe("JSON Schema (draft-07) assertions", () => {
  it("supports local JSON Pointer $ref (including definitions and recursive refs) and allows literal $ref property names", () => {
    const schema: JsonObject = {
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      additionalProperties: false,
      required: ["id", "tag"],
      properties: {
        id: { $ref: "#/definitions/orderId" },
        tag: { type: "string" },
        $ref: { type: "string" },
        child: { $ref: "#" },
      },
      definitions: {
        orderId: {
          type: "string",
          pattern: "^ORD-[0-9]{4,}$",
        },
      },
    };

    const suite = validateSuite({
      version: 1,
      cases: [
        {
          id: "local-refs",
          input: {},
          assertions: [{ type: "schema", schema }],
        },
      ],
    });

    const validDoc = {
      id: "ORD-1042",
      tag: "root",
      $ref: "literal-field-value",
      child: {
        id: "ORD-1043",
        tag: "nested",
      },
    };
    const passResults = evaluateAssertions(
      validDoc,
      suite.cases[0]!.assertions,
    );
    assert.equal(passResults[0]?.type, "schema");
    assert.equal(passResults[0]?.passed, true);
    assert.deepEqual(passResults[0]?.errors, []);

    const invalidDoc = {
      id: "BAD",
      tag: "root",
      extra: 123,
    };
    const failResults = evaluateAssertions(
      invalidDoc,
      suite.cases[0]!.assertions,
    );
    assert.equal(failResults[0]?.type, "schema");
    assert.equal(failResults[0]?.passed, false);
    assert.ok((failResults[0]?.errors.length ?? 0) >= 2);
    assert.ok(
      failResults[0]?.errors.some(
        (err) => err.path === "/id" && err.keyword === "pattern",
      ),
    );
    assert.ok(
      failResults[0]?.errors.some(
        (err) =>
          err.keyword === "additionalProperties" &&
          err.message.includes('"extra"'),
      ),
    );
  });

  it("does not coerce types or mutate responses (defaults and additionalProperties)", () => {
    const response: JsonObject = {
      count: "42",
      extra: "keep-me",
    };
    const snapshot = structuredClone(response);

    const results = evaluateAssertions(response, [
      {
        type: "schema",
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            count: { type: "integer" },
            role: { type: "string", default: "injected-default" },
          },
        },
      },
      { type: "absent", path: "/role" },
      { type: "equals", path: "/count", expected: "42" },
      { type: "equals", path: "/extra", expected: "keep-me" },
    ]);

    assert.equal(results[0]?.passed, false);
    assert.equal(results[1]?.passed, true);
    assert.equal(results[2]?.passed, true);
    assert.equal(results[3]?.passed, true);
    assert.deepEqual(response, snapshot);
  });

  it("rejects external $ref, non-pointer anchors, broken local $ref, invalid draft-07 schemas, and unsupported dialects before any HTTP request", async () => {
    let requestCount = 0;
    const server: Server = createServer((_req, res) => {
      requestCount += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once("error", rejectListen);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", rejectListen);
        resolveListen();
      });
    });
    const port = (server.address() as AddressInfo).port;
    cleanupCallbacks.push(async () => {
      server.closeAllConnections();
      await new Promise<void>((res, rej) =>
        server.close((err) => (err ? rej(err) : res())),
      );
    });

    const invalidSchemas: Array<{ name: string; schema: JsonObject; pattern: RegExp }> = [
      {
        name: "external-http-ref",
        schema: { $ref: "https://example.test/external-schema.json" },
        pattern: /external or non-pointer reference/i,
      },
      {
        name: "external-file-ref",
        schema: {
          type: "object",
          properties: {
            order: { $ref: "./other-schema.json#/definitions/order" },
          },
        },
        pattern: /external or non-pointer reference/i,
      },
      {
        name: "non-pointer-anchor-ref",
        schema: {
          definitions: { a: { $id: "#myAnchor", type: "string" } },
          $ref: "#myAnchor",
        },
        pattern: /external or non-pointer reference/i,
      },
      {
        name: "missing-local-ref",
        schema: {
          type: "object",
          properties: {
            category: { $ref: "#/definitions/doesNotExist" },
          },
        },
        pattern: /invalid JSON Schema draft-07/i,
      },
      {
        name: "invalid-draft07-keyword-value",
        schema: { type: "not-a-valid-json-type" },
        pattern: /invalid JSON Schema draft-07/i,
      },
      {
        name: "invalid-regex-pattern",
        schema: { type: "string", pattern: "[unclosed" },
        pattern: /invalid JSON Schema draft-07/i,
      },
      {
        name: "unsupported-2020-12-dialect",
        schema: {
          $schema: "https://json-schema.org/draft/2020-12/schema",
          type: "object",
        },
        pattern: /unsupported schema dialect/i,
      },
      {
        name: "async-root-schema",
        schema: {
          $async: true,
          type: "object",
        },
        pattern: /asynchronous JSON Schemas/i,
      },
      {
        name: "async-nested-subschema",
        schema: {
          type: "object",
          properties: {
            nested: {
              $async: true,
              type: "string",
            },
          },
        },
        pattern: /asynchronous JSON Schemas/i,
      },
    ];

    const tempDir = await createTempDir();

    for (const entry of invalidSchemas) {
      assert.throws(
        () =>
          validateSuite({
            version: 1,
            cases: [
              {
                id: entry.name,
                input: {},
                assertions: [{ type: "schema", schema: entry.schema }],
              },
            ],
          }),
        (err: unknown) => {
          assert.ok(err instanceof SuiteValidationError);
          assert.match(err.message, entry.pattern);
          return true;
        },
      );

      const suitePath = join(tempDir, `${entry.name}.json`);
      await writeFile(
        suitePath,
        JSON.stringify({
          version: 1,
          cases: [
            {
              id: entry.name,
              input: {},
              assertions: [{ type: "schema", schema: entry.schema }],
            },
          ],
        }),
        "utf8",
      );

      const cliResult = await runCliSubprocess([
        "run",
        "--suite",
        suitePath,
        "--url",
        `http://127.0.0.1:${port}/workflow`,
      ]);
      assert.equal(
        cliResult.exitCode,
        2,
        `expected exit code 2 for ${entry.name}`,
      );
      assert.match(cliResult.stderr, entry.pattern);
    }

    assert.equal(requestCount, 0);
  });

  it("prints actionable schema failure diagnostics in terminal output and report JSON", async () => {
    const server: Server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          category: "unknown-bucket",
          priority: "normal",
          needsHumanReview: false,
          hallucinatedField: true,
        }),
      );
    });
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once("error", rejectListen);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", rejectListen);
        resolveListen();
      });
    });
    const port = (server.address() as AddressInfo).port;
    cleanupCallbacks.push(async () => {
      server.closeAllConnections();
      await new Promise<void>((res, rej) =>
        server.close((err) => (err ? rej(err) : res())),
      );
    });

    const tempDir = await createTempDir();
    const suitePath = join(tempDir, "schema-fail-suite.json");
    const reportPath = join(tempDir, "schema-fail-report.json");
    await writeFile(
      suitePath,
      JSON.stringify({
        version: 1,
        cases: [
          {
            id: "schema-mismatch",
            input: { subject: "test", body: "test" },
            assertions: [
              {
                type: "schema",
                schema: {
                  $schema: "http://json-schema.org/draft-07/schema#",
                  type: "object",
                  additionalProperties: false,
                  required: ["category", "priority", "needsHumanReview"],
                  properties: {
                    category: {
                      type: "string",
                      enum: ["shipping", "billing", "account", "general"],
                    },
                    priority: { type: "string" },
                    needsHumanReview: { type: "boolean" },
                  },
                },
              },
            ],
          },
        ],
      }),
      "utf8",
    );

    const cliResult = await runCliSubprocess([
      "run",
      "--suite",
      suitePath,
      "--url",
      `http://127.0.0.1:${port}/workflow`,
      "--report",
      reportPath,
    ]);

    assert.equal(cliResult.exitCode, 1);
    assert.match(cliResult.stdout, /\[FAIL\] schema-mismatch/);
    assert.match(cliResult.stdout, /schema "" \(root\): failed JSON Schema validation/);
    assert.match(cliResult.stdout, /\/category \(enum\)/);
    assert.match(cliResult.stdout, /hallucinatedField/);

    const report = JSON.parse(
      await readFile(reportPath, "utf8"),
    ) as BenchmarkReport;
    const schemaAssertion = report.cases[0]?.assertions[0];
    assert.equal(schemaAssertion?.type, "schema");
    assert.equal(schemaAssertion?.path, "");
    assert.equal(schemaAssertion?.passed, false);
    assert.equal(schemaAssertion?.errors.length, 2);
  });

  it("records a runtime schema evaluation error (circular $ref) as a case error, continues to subsequent cases, and writes the report", async () => {
    let requestCount = 0;
    const server: Server = createServer((_req, res) => {
      requestCount += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once("error", rejectListen);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", rejectListen);
        resolveListen();
      });
    });
    const port = (server.address() as AddressInfo).port;
    cleanupCallbacks.push(async () => {
      server.closeAllConnections();
      await new Promise<void>((res, rej) =>
        server.close((err) => (err ? rej(err) : res())),
      );
    });

    const tempDir = await createTempDir();
    const suitePath = join(tempDir, "circular-ref-suite.json");
    const reportPath = join(tempDir, "circular-ref-report.json");
    await writeFile(
      suitePath,
      JSON.stringify({
        version: 1,
        cases: [
          {
            id: "circular-schema-case",
            input: { step: 1 },
            assertions: [
              {
                type: "schema",
                schema: {
                  $schema: "http://json-schema.org/draft-07/schema#",
                  definitions: {
                    a: { allOf: [{ $ref: "#/definitions/b" }] },
                    b: { allOf: [{ $ref: "#/definitions/a" }] },
                  },
                  $ref: "#/definitions/a",
                },
              },
            ],
          },
          {
            id: "valid-case-after-circular",
            input: { step: 2 },
            assertions: [
              {
                type: "schema",
                schema: {
                  $schema: "http://json-schema.org/draft-07/schema#",
                  type: "object",
                  required: ["ok"],
                  properties: {
                    ok: { type: "boolean" },
                  },
                },
              },
              { type: "equals", path: "/ok", expected: true },
            ],
          },
        ],
      }),
      "utf8",
    );

    const cliResult = await runCliSubprocess([
      "run",
      "--suite",
      suitePath,
      "--url",
      `http://127.0.0.1:${port}/workflow`,
      "--report",
      reportPath,
    ]);

    assert.equal(cliResult.exitCode, 1);
    assert.equal(cliResult.stderr, "");
    assert.equal(requestCount, 2);
    assert.match(cliResult.stdout, /\[ERROR\] circular-schema-case/);
    assert.match(cliResult.stdout, /schema_evaluation:/);
    assert.match(cliResult.stdout, /\[PASS\] valid-case-after-circular/);
    assert.match(cliResult.stdout, /Summary: 1 passed, 0 failed, 1 error/);

    const report = JSON.parse(
      await readFile(reportPath, "utf8"),
    ) as BenchmarkReport;
    assert.equal(report.summary.total, 2);
    assert.equal(report.summary.passed, 1);
    assert.equal(report.summary.failed, 0);
    assert.equal(report.summary.error, 1);
    assert.equal(report.cases[0]?.id, "circular-schema-case");
    assert.equal(report.cases[0]?.status, "error");
    assert.equal(report.cases[0]?.httpStatus, 200);
    assert.equal(report.cases[0]?.error?.kind, "schema_evaluation");
    assert.match(report.cases[0]?.error?.message ?? "", /Schema evaluation failed/);
    assert.equal(report.cases[1]?.id, "valid-case-after-circular");
    assert.equal(report.cases[1]?.status, "passed");
  });
});

describe("20-case deterministic email triage demo (baseline vs candidate)", () => {
  it("produces exactly 2 fixes and 1 hallucinated-orderId regression between baseline and candidate", async () => {
    const suiteRaw = await readFile("examples/email-triage.json", "utf8");
    const suite = validateSuite(JSON.parse(suiteRaw)) as Suite;
    assert.equal(suite.cases.length, 20);
    for (const testCase of suite.cases) {
      assert.ok(
        testCase.assertions.some((assertion) => assertion.type === "schema"),
        `case ${testCase.id} must include a schema assertion`,
      );
    }

    const demoServer = await startDemoServer({ host: "127.0.0.1", port: 0 });
    cleanupCallbacks.push(demoServer.close);

    const tempDir = await createTempDir();
    const baselineReportPath = join(tempDir, "baseline.json");
    const candidateReportPath = join(tempDir, "candidate.json");

    const baselineCli = await runCliSubprocess([
      "run",
      "--suite",
      "examples/email-triage.json",
      "--url",
      `${demoServer.baseUrl}/baseline`,
      "--report",
      baselineReportPath,
    ]);
    assert.equal(baselineCli.exitCode, 1);
    assert.equal(baselineCli.stderr, "");

    const candidateCli = await runCliSubprocess([
      "run",
      "--suite",
      "examples/email-triage.json",
      "--url",
      `${demoServer.baseUrl}/candidate`,
      "--report",
      candidateReportPath,
    ]);
    assert.equal(candidateCli.exitCode, 1);
    assert.equal(candidateCli.stderr, "");

    const baselineReport = JSON.parse(
      await readFile(baselineReportPath, "utf8"),
    ) as BenchmarkReport;
    const candidateReport = JSON.parse(
      await readFile(candidateReportPath, "utf8"),
    ) as BenchmarkReport;

    assert.deepEqual(
      {
        total: baselineReport.summary.total,
        passed: baselineReport.summary.passed,
        failed: baselineReport.summary.failed,
        error: baselineReport.summary.error,
      },
      { total: 20, passed: 18, failed: 2, error: 0 },
    );
    assert.deepEqual(
      {
        total: candidateReport.summary.total,
        passed: candidateReport.summary.passed,
        failed: candidateReport.summary.failed,
        error: candidateReport.summary.error,
      },
      { total: 20, passed: 19, failed: 1, error: 0 },
    );

    const baselineFailedIds = baselineReport.cases
      .filter((c) => c.status !== "passed")
      .map((c) => c.id);
    const candidateFailedIds = candidateReport.cases
      .filter((c) => c.status !== "passed")
      .map((c) => c.id);

    assert.deepEqual(baselineFailedIds, [
      "billing-refund-duplicate-charge",
      "billing-invoice-for-delivered-shipment",
    ]);
    assert.deepEqual(candidateFailedIds, ["no-order-reference"]);

    // Verify deterministic diff: 2 fixes, 1 regression, 17 unchanged passes.
    const baselineStatusById = new Map(
      baselineReport.cases.map((c) => [c.id, c.status]),
    );
    const fixes: string[] = [];
    const regressions: string[] = [];
    let unchangedPassed = 0;

    for (const candidateCase of candidateReport.cases) {
      const baselineStatus = baselineStatusById.get(candidateCase.id);
      assert.notEqual(baselineStatus, undefined);
      if (baselineStatus !== "passed" && candidateCase.status === "passed") {
        fixes.push(candidateCase.id);
      } else if (
        baselineStatus === "passed" &&
        candidateCase.status !== "passed"
      ) {
        regressions.push(candidateCase.id);
      } else if (
        baselineStatus === "passed" &&
        candidateCase.status === "passed"
      ) {
        unchangedPassed += 1;
      }
    }

    assert.deepEqual(fixes, [
      "billing-refund-duplicate-charge",
      "billing-invoice-for-delivered-shipment",
    ]);
    assert.deepEqual(regressions, ["no-order-reference"]);
    assert.equal(unchangedPassed, 17);

    // Verify the exact regression detail: candidate invents /orderId "ORD-0000" while passing schema.
    const regressedCase = candidateReport.cases.find(
      (c) => c.id === "no-order-reference",
    );
    assert.equal(regressedCase?.assertions[0]?.type, "schema");
    assert.equal(regressedCase?.assertions[0]?.passed, true);
    const absentOrder = regressedCase?.assertions.find(
      (a) => a.type === "absent" && a.path === "/orderId",
    );
    assert.equal(absentOrder?.type, "absent");
    assert.equal(absentOrder.passed, false);
    assert.deepEqual(absentOrder.actual, { present: true, value: "ORD-0000" });

    // Verify lookalike references do not trigger false orderId extraction in either version.
    const lookalikeIds = [
      "shipping-lookalike-ticket-id",
      "shipping-lookalike-sku-code",
      "shipping-lookalike-substring-record",
      "shipping-lookalike-short-ord",
      "billing-lookalike-invoice-id",
      "account-urgent-locked-login",
      "general-lookalike-promo-code",
    ];
    for (const id of lookalikeIds) {
      assert.equal(
        baselineReport.cases.find((c) => c.id === id)?.status,
        "passed",
        `baseline lookalike case ${id} should pass`,
      );
      assert.equal(
        candidateReport.cases.find((c) => c.id === id)?.status,
        "passed",
        `candidate lookalike case ${id} should pass`,
      );
    }
  });
});
