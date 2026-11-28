import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import type { BenchmarkReport } from "../src/types.js";
import {
  compareReports,
  filterComparedCases,
  filterSingleCases,
} from "../web/src/lib/compare.js";
import {
  ABSENT_VALUE_LABEL,
  alignCaseAssertions,
  formatObservedValue,
} from "../web/src/lib/format.js";
import { parseReportJson } from "../web/src/lib/report-parser.js";

function makeMinimalReport(
  cases: BenchmarkReport["cases"],
  overrides: Partial<BenchmarkReport> = {},
): BenchmarkReport {
  const passed = cases.filter((c) => c.status === "passed").length;
  const failed = cases.filter((c) => c.status === "failed").length;
  const error = cases.filter((c) => c.status === "error").length;

  return {
    version: 1,
    generatedAt: "2026-11-28T04:00:00.000Z",
    suite: { path: "examples/test.json", version: 1 },
    target: { url: "http://127.0.0.1:8787/workflow" },
    summary: {
      total: cases.length,
      passed,
      failed,
      error,
      durationMs: 10,
    },
    cases,
    ...overrides,
  };
}

describe("Web report parser", () => {
  it("handles empty input, invalid JSON, unsupported version, and invalid structure", () => {
    const empty = parseReportJson("   ");
    assert.equal(empty.ok, false);
    assert.equal(empty.kind, "empty");

    const invalidJson = parseReportJson("{broken");
    assert.equal(invalidJson.ok, false);
    assert.equal(invalidJson.kind, "invalid_json");

    const wrongVersion = parseReportJson(JSON.stringify({ version: 2, cases: [] }));
    assert.equal(wrongVersion.ok, false);
    assert.equal(wrongVersion.kind, "unsupported_version");
    assert.match(wrongVersion.message, /version 1/i);

    const missingVersion = parseReportJson(JSON.stringify({ cases: [] }));
    assert.equal(missingVersion.ok, false);
    assert.equal(missingVersion.kind, "unsupported_version");

    const duplicateIds = parseReportJson(
      JSON.stringify(
        makeMinimalReport([
          { id: "dup", status: "passed", durationMs: 1, assertions: [] },
          { id: "dup", status: "failed", durationMs: 1, assertions: [] },
        ]),
      ),
    );
    assert.equal(duplicateIds.ok, false);
    assert.equal(duplicateIds.kind, "invalid_structure");
    assert.match(duplicateIds.message, /Duplicate case id/);
  });

  it("parses the bundled CLI-generated baseline and candidate reports", async () => {
    const [baseRaw, candRaw] = await Promise.all([
      readFile("web/public/examples/baseline.json", "utf8"),
      readFile("web/public/examples/candidate.json", "utf8"),
    ]);

    const baseParsed = parseReportJson(baseRaw);
    const candParsed = parseReportJson(candRaw);

    assert.equal(baseParsed.ok, true);
    assert.equal(candParsed.ok, true);
    assert.equal(baseParsed.report.summary.total, 20);
    assert.equal(baseParsed.report.summary.passed, 18);
    assert.equal(baseParsed.report.summary.failed, 2);
    assert.equal(candParsed.report.summary.total, 20);
    assert.equal(candParsed.report.summary.passed, 19);
    assert.equal(candParsed.report.summary.failed, 1);
  });
});

describe("Report comparison, alignment, and filtering", () => {
  it("classifies regressions, fixes, added, removed, and unchanged transitions accurately", () => {
    const baseline = makeMinimalReport([
      { id: "pass-to-fail", status: "passed", durationMs: 1, assertions: [] },
      { id: "pass-to-error", status: "passed", durationMs: 1, assertions: [] },
      { id: "fail-to-pass", status: "failed", durationMs: 1, assertions: [] },
      { id: "error-to-pass", status: "error", durationMs: 1, assertions: [] },
      { id: "removed-case", status: "passed", durationMs: 1, assertions: [] },
      { id: "still-pass", status: "passed", durationMs: 1, assertions: [] },
      { id: "fail-to-error", status: "failed", durationMs: 1, assertions: [] },
    ]);

    const candidate = makeMinimalReport([
      { id: "pass-to-fail", status: "failed", durationMs: 1, assertions: [] },
      { id: "pass-to-error", status: "error", durationMs: 1, assertions: [] },
      { id: "fail-to-pass", status: "passed", durationMs: 1, assertions: [] },
      { id: "error-to-pass", status: "passed", durationMs: 1, assertions: [] },
      { id: "still-pass", status: "passed", durationMs: 1, assertions: [] },
      { id: "fail-to-error", status: "error", durationMs: 1, assertions: [] },
      { id: "added-case", status: "passed", durationMs: 1, assertions: [] },
    ]);

    const comparison = compareReports(baseline, candidate);
    assert.deepEqual(comparison.summary, {
      total: 8,
      regression: 2,
      fix: 2,
      added: 1,
      removed: 1,
      unchanged: 2,
    });

    const outcomeById = Object.fromEntries(
      comparison.cases.map((item) => [item.id, item.outcome]),
    );
    assert.deepEqual(outcomeById, {
      "pass-to-fail": "regression",
      "pass-to-error": "regression",
      "fail-to-pass": "fix",
      "error-to-pass": "fix",
      "removed-case": "removed",
      "still-pass": "unchanged",
      "fail-to-error": "unchanged",
      "added-case": "added",
    });
  });

  it("compares CLI-generated example reports and aligns no-order-reference absent vs ORD-0000 side by side", async () => {
    const [baseRaw, candRaw] = await Promise.all([
      readFile("web/public/examples/baseline.json", "utf8"),
      readFile("web/public/examples/candidate.json", "utf8"),
    ]);

    const baseParsed = parseReportJson(baseRaw);
    const candParsed = parseReportJson(candRaw);
    assert.equal(baseParsed.ok, true);
    assert.equal(candParsed.ok, true);

    const comparison = compareReports(baseParsed.report, candParsed.report);
    assert.deepEqual(comparison.summary, {
      total: 20,
      regression: 1,
      fix: 2,
      added: 0,
      removed: 0,
      unchanged: 17,
    });

    const regressions = filterComparedCases(comparison.cases, "regression", "");
    assert.equal(regressions.length, 1);
    const regressionCase = regressions[0]!;
    assert.equal(regressionCase.id, "no-order-reference");

    const aligned = alignCaseAssertions(
      regressionCase.baseline,
      regressionCase.candidate,
    );
    // The changed assertion (/orderId) is prioritized first.
    const first = aligned[0];
    assert.equal(first?.type, "absent");
    assert.equal(first?.path, "/orderId");
    assert.equal(first?.changed, true);
    assert.equal(first?.baseline?.type, "absent");
    assert.equal(first?.candidate?.type, "absent");
    assert.equal(formatObservedValue(first.baseline.actual), ABSENT_VALUE_LABEL);
    assert.equal(formatObservedValue(first.candidate.actual), '"ORD-0000"');

    // Search filters work on observed value and case ID.
    const foundByValue = filterComparedCases(
      comparison.cases,
      "all",
      "ORD-0000",
    );
    assert.deepEqual(
      foundByValue.map((item) => item.id),
      ["no-order-reference"],
    );

    const singleFailed = filterSingleCases(
      baseParsed.report.cases,
      "failed",
      "invoice",
    );
    assert.deepEqual(
      singleFailed.map((item) => item.id),
      ["billing-invoice-for-delivered-shipment"],
    );
  });

  it("detects changed equals expectations even when observed values and statuses match, while keeping status comparison rules intact", () => {
    const baseline = makeMinimalReport([
      {
        id: "expectation-drift-case",
        status: "failed",
        durationMs: 2,
        assertions: [
          {
            type: "equals",
            path: "/category",
            passed: false,
            expected: "shipping",
            actual: { present: true, value: "billing" },
            message: 'Expected path /category to equal "shipping", but observed "billing"',
          },
          {
            type: "equals",
            path: "/meta",
            passed: true,
            expected: { a: 1, b: 2 },
            actual: { present: true, value: { b: 2, a: 1 } },
            message: 'Path /meta equals {"a":1,"b":2}',
          },
        ],
      },
    ]);

    const candidate = makeMinimalReport([
      {
        id: "expectation-drift-case",
        status: "failed",
        durationMs: 2,
        assertions: [
          {
            type: "equals",
            path: "/category",
            passed: false,
            expected: "general",
            actual: { present: true, value: "billing" },
            message: 'Expected path /category to equal "general", but observed "billing"',
          },
          {
            type: "equals",
            path: "/meta",
            passed: true,
            expected: { b: 2, a: 1 },
            actual: { present: true, value: { a: 1, b: 2 } },
            message: 'Path /meta equals {"b":2,"a":1}',
          },
        ],
      },
    ]);

    const comparison = compareReports(baseline, candidate);
    // Spec rule preserved: failed -> failed stays "unchanged".
    assert.equal(comparison.summary.unchanged, 1);
    assert.equal(comparison.summary.regression, 0);
    assert.equal(comparison.summary.fix, 0);
    assert.equal(comparison.cases[0]?.outcome, "unchanged");

    const aligned = alignCaseAssertions(
      comparison.cases[0]?.baseline,
      comparison.cases[0]?.candidate,
    );

    const categoryDiff = aligned.find((a) => a.path === "/category");
    assert.ok(categoryDiff);
    assert.equal(categoryDiff.expectationChanged, true);
    assert.equal(categoryDiff.changed, true);
    assert.equal(categoryDiff.baseline?.type, "equals");
    assert.equal(categoryDiff.candidate?.type, "equals");
    assert.equal(categoryDiff.baseline.expected, "shipping");
    assert.equal(categoryDiff.candidate.expected, "general");
    assert.deepEqual(categoryDiff.baseline.actual, {
      present: true,
      value: "billing",
    });
    assert.deepEqual(categoryDiff.candidate.actual, {
      present: true,
      value: "billing",
    });

    // Different key order in identical JSON objects must NOT trigger expectationChanged or changed.
    const metaDiff = aligned.find((a) => a.path === "/meta");
    assert.ok(metaDiff);
    assert.equal(metaDiff.expectationChanged, false);
    assert.equal(metaDiff.changed, false);
  });
});
