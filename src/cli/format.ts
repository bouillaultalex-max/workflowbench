import {
  formatJsonValue,
  formatPointerLabel,
} from "../engine/json-pointer.js";
import type {
  AssertionResult,
  BenchmarkReport,
  CaseReport,
  ObservedValue,
} from "../types.js";

function formatObserved(observed: ObservedValue): string {
  return observed.present ? formatJsonValue(observed.value) : "<absent>";
}

function formatFailedAssertion(assertion: AssertionResult): string[] {
  const pathLabel = formatPointerLabel(assertion.path);

  if (assertion.type === "equals") {
    const expectedText = formatJsonValue(assertion.expected);
    const observedText = formatObserved(assertion.actual);
    return [
      `  - equals ${pathLabel}: expected ${expectedText}, observed ${observedText}`,
    ];
  }

  if (assertion.type === "absent") {
    const observedText = formatObserved(assertion.actual);
    return [
      `  - absent ${pathLabel}: expected <absent>, observed ${observedText}`,
    ];
  }

  const errorCount = assertion.errors.length;
  const errorWord = errorCount === 1 ? "violation" : "violations";
  const lines = [
    `  - schema ${pathLabel}: failed JSON Schema validation (${errorCount} ${errorWord})`,
  ];
  for (const violation of assertion.errors) {
    const violationPath = formatPointerLabel(violation.path);
    lines.push(
      `    * ${violationPath} (${violation.keyword}): ${violation.message}`,
    );
  }
  return lines;
}

function formatCaseLine(caseReport: CaseReport): string[] {
  const badge =
    caseReport.status === "passed"
      ? "[PASS]"
      : caseReport.status === "failed"
        ? "[FAIL]"
        : "[ERROR]";

  const lines = [`${badge} ${caseReport.id} (${caseReport.durationMs} ms)`];

  if (caseReport.status === "failed") {
    for (const assertion of caseReport.assertions) {
      if (!assertion.passed) {
        lines.push(...formatFailedAssertion(assertion));
      }
    }
  } else if (caseReport.status === "error" && caseReport.error !== undefined) {
    lines.push(`  - ${caseReport.error.kind}: ${caseReport.error.message}`);
  }

  return lines;
}

export function formatReportSummary(
  report: BenchmarkReport,
  reportPath?: string,
): string {
  const caseWord = report.summary.total === 1 ? "case" : "cases";
  const errorWord = report.summary.error === 1 ? "error" : "errors";

  const lines: string[] = [
    "WorkflowBench run",
    `Suite: ${report.suite.path} (${report.summary.total} ${caseWord})`,
    `Target: ${report.target.url}`,
    "",
  ];

  for (const caseReport of report.cases) {
    lines.push(...formatCaseLine(caseReport));
  }

  lines.push(
    "",
    `Summary: ${report.summary.passed} passed, ${report.summary.failed} failed, ${report.summary.error} ${errorWord} (${report.summary.total} total, ${report.summary.durationMs} ms)`,
  );

  if (reportPath !== undefined) {
    lines.push(`Report: ${reportPath}`);
  }

  return lines.join("\n");
}
