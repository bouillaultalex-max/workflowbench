import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { AbsentAssertionResult, BenchmarkReport } from "../types.js";
import { startDemoServer } from "./server.js";

const SUITE_PATH = "examples/email-triage.json";
const BASELINE_REPORT_PATH = "artifacts/baseline.json";
const CANDIDATE_REPORT_PATH = "artifacts/candidate.json";
const CLI_PATH = resolve("dist/cli.js");

function runCliProcess(args: readonly string[]): Promise<number> {
  return new Promise((resolveExit, rejectExit) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      stdio: "inherit",
    });

    child.once("error", rejectExit);
    child.once("close", (code, signal) => {
      if (signal !== null) {
        rejectExit(new Error(`CLI terminated by signal ${signal}`));
        return;
      }
      resolveExit(code ?? 1);
    });
  });
}

async function readReport(path: string): Promise<BenchmarkReport> {
  const raw = await readFile(path, "utf8");
  return JSON.parse(raw) as BenchmarkReport;
}

function assertEqualIdList(
  actual: readonly string[],
  expected: readonly string[],
  label: string,
): void {
  if (
    actual.length !== expected.length ||
    actual.some((id, index) => id !== expected[index])
  ) {
    throw new Error(
      `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

async function main(): Promise<void> {
  const server = await startDemoServer({ host: "127.0.0.1", port: 0 });

  try {
    process.stdout.write("=== Running baseline workflow ===\n");
    const baselineExitCode = await runCliProcess([
      "run",
      "--suite",
      SUITE_PATH,
      "--url",
      `${server.baseUrl}/baseline`,
      "--report",
      BASELINE_REPORT_PATH,
    ]);

    if (baselineExitCode !== 1) {
      throw new Error(
        `Demo expected baseline CLI exit code 1, but got ${baselineExitCode}`,
      );
    }

    process.stdout.write("\n=== Running candidate workflow ===\n");
    const candidateExitCode = await runCliProcess([
      "run",
      "--suite",
      SUITE_PATH,
      "--url",
      `${server.baseUrl}/candidate`,
      "--report",
      CANDIDATE_REPORT_PATH,
    ]);

    if (candidateExitCode !== 1) {
      throw new Error(
        `Demo expected candidate CLI exit code 1, but got ${candidateExitCode}`,
      );
    }

    const baselineReport = await readReport(BASELINE_REPORT_PATH);
    const candidateReport = await readReport(CANDIDATE_REPORT_PATH);

    if (
      baselineReport.version !== 1 ||
      baselineReport.summary.total !== 20 ||
      baselineReport.summary.passed !== 18 ||
      baselineReport.summary.failed !== 2 ||
      baselineReport.summary.error !== 0
    ) {
      throw new Error(
        `Unexpected baseline report summary: ${JSON.stringify(baselineReport.summary)}`,
      );
    }

    if (
      candidateReport.version !== 1 ||
      candidateReport.summary.total !== 20 ||
      candidateReport.summary.passed !== 19 ||
      candidateReport.summary.failed !== 1 ||
      candidateReport.summary.error !== 0
    ) {
      throw new Error(
        `Unexpected candidate report summary: ${JSON.stringify(candidateReport.summary)}`,
      );
    }

    const baselineById = new Map(
      baselineReport.cases.map((item) => [item.id, item]),
    );
    const fixedIds: string[] = [];
    const regressedIds: string[] = [];

    for (const candidateCase of candidateReport.cases) {
      const baselineCase = baselineById.get(candidateCase.id);
      if (baselineCase === undefined) {
        throw new Error(`Missing case ${candidateCase.id} in baseline report`);
      }
      if (
        baselineCase.status !== "passed" &&
        candidateCase.status === "passed"
      ) {
        fixedIds.push(candidateCase.id);
      } else if (
        baselineCase.status === "passed" &&
        candidateCase.status !== "passed"
      ) {
        regressedIds.push(candidateCase.id);
      }
    }

    assertEqualIdList(
      fixedIds,
      [
        "billing-refund-duplicate-charge",
        "billing-invoice-for-delivered-shipment",
      ],
      "Candidate fixes",
    );
    assertEqualIdList(
      regressedIds,
      ["no-order-reference"],
      "Candidate regressions",
    );

    const regressedCase = candidateReport.cases.find(
      (item) => item.id === "no-order-reference",
    );
    const absentOrderAssertion = regressedCase?.assertions.find(
      (assertion): assertion is AbsentAssertionResult =>
        assertion.type === "absent" && assertion.path === "/orderId",
    );
    if (
      absentOrderAssertion === undefined ||
      absentOrderAssertion.passed ||
      !absentOrderAssertion.actual.present ||
      absentOrderAssertion.actual.value !== "ORD-0000"
    ) {
      throw new Error(
        `Expected candidate regression on "no-order-reference" to invent /orderId "ORD-0000"`,
      );
    }

    process.stdout.write(
      `\nDemo verification passed:\n` +
        `  - Baseline:  exit 1 (18 passed, 2 failed) -> ${BASELINE_REPORT_PATH}\n` +
        `  - Candidate: exit 1 (19 passed, 1 failed) -> ${CANDIDATE_REPORT_PATH}\n` +
        `  - Diff:      2 fixes (${fixedIds.join(", ")}), 1 regression (${regressedIds.join(", ")})\n`,
    );
  } finally {
    await server.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Demo failed: ${message}\n`);
  process.exitCode = 1;
});
