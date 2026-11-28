import type {
  AssertionResult,
  BenchmarkReport,
  CaseReport,
  CaseStatus,
} from "../../../src/types.js";
import { formatExpectedValue, formatObservedValue } from "./format.js";

export type ComparisonOutcome =
  | "regression"
  | "fix"
  | "added"
  | "removed"
  | "unchanged";

export interface ComparedCase {
  readonly id: string;
  readonly outcome: ComparisonOutcome;
  readonly baseline?: CaseReport;
  readonly candidate?: CaseReport;
}

export interface ComparisonSummary {
  readonly total: number;
  readonly regression: number;
  readonly fix: number;
  readonly added: number;
  readonly removed: number;
  readonly unchanged: number;
}

export interface ReportComparison {
  readonly baseline: BenchmarkReport;
  readonly candidate: BenchmarkReport;
  readonly summary: ComparisonSummary;
  readonly cases: readonly ComparedCase[];
}

function classifyTransition(
  baseline?: CaseReport,
  candidate?: CaseReport,
): ComparisonOutcome {
  if (baseline === undefined) {
    return "added";
  }
  if (candidate === undefined) {
    return "removed";
  }

  const baselinePassed = baseline.status === "passed";
  const candidatePassed = candidate.status === "passed";

  if (baselinePassed && !candidatePassed) {
    return "regression";
  }
  if (!baselinePassed && candidatePassed) {
    return "fix";
  }
  return "unchanged";
}

export function compareReports(
  baseline: BenchmarkReport,
  candidate: BenchmarkReport,
): ReportComparison {
  const candidateById = new Map(
    candidate.cases.map((item) => [item.id, item]),
  );
  const visitedIds = new Set<string>();
  const comparedCases: ComparedCase[] = [];

  const counts = {
    regression: 0,
    fix: 0,
    added: 0,
    removed: 0,
    unchanged: 0,
  };

  for (const baseCase of baseline.cases) {
    visitedIds.add(baseCase.id);
    const candCase = candidateById.get(baseCase.id);
    const outcome = classifyTransition(baseCase, candCase);
    counts[outcome] += 1;
    comparedCases.push({
      id: baseCase.id,
      outcome,
      baseline: baseCase,
      ...(candCase !== undefined ? { candidate: candCase } : {}),
    });
  }

  for (const candCase of candidate.cases) {
    if (visitedIds.has(candCase.id)) {
      continue;
    }
    const outcome = classifyTransition(undefined, candCase);
    counts[outcome] += 1;
    comparedCases.push({
      id: candCase.id,
      outcome,
      candidate: candCase,
    });
  }

  return {
    baseline,
    candidate,
    summary: {
      total: comparedCases.length,
      ...counts,
    },
    cases: comparedCases,
  };
}

function collectAssertionSearchText(assertion: AssertionResult): string {
  const parts = [
    assertion.type,
    assertion.path,
    assertion.message,
    formatExpectedValue(assertion),
  ];

  if (assertion.type === "equals" || assertion.type === "absent") {
    parts.push(formatObservedValue(assertion.actual));
  } else {
    for (const violation of assertion.errors) {
      parts.push(violation.path, violation.keyword, violation.message);
    }
  }

  return parts.join(" ");
}

function caseMatchesQuery(caseReport: CaseReport, normalizedQuery: string): boolean {
  if (caseReport.id.toLowerCase().includes(normalizedQuery)) {
    return true;
  }
  if (
    caseReport.error !== undefined &&
    `${caseReport.error.kind} ${caseReport.error.message}`
      .toLowerCase()
      .includes(normalizedQuery)
  ) {
    return true;
  }
  return caseReport.assertions.some((assertion) =>
    collectAssertionSearchText(assertion)
      .toLowerCase()
      .includes(normalizedQuery),
  );
}

export function filterSingleCases(
  cases: readonly CaseReport[],
  statusFilter: "all" | CaseStatus,
  query: string,
): CaseReport[] {
  const normalized = query.trim().toLowerCase();
  return cases.filter((item) => {
    if (statusFilter !== "all" && item.status !== statusFilter) {
      return false;
    }
    if (normalized.length === 0) {
      return true;
    }
    return caseMatchesQuery(item, normalized);
  });
}

export function filterComparedCases(
  cases: readonly ComparedCase[],
  outcomeFilter: "all" | ComparisonOutcome,
  query: string,
): ComparedCase[] {
  const normalized = query.trim().toLowerCase();
  return cases.filter((item) => {
    if (outcomeFilter !== "all" && item.outcome !== outcomeFilter) {
      return false;
    }
    if (normalized.length === 0) {
      return true;
    }
    if (item.id.toLowerCase().includes(normalized)) {
      return true;
    }
    if (
      item.baseline !== undefined &&
      caseMatchesQuery(item.baseline, normalized)
    ) {
      return true;
    }
    if (
      item.candidate !== undefined &&
      caseMatchesQuery(item.candidate, normalized)
    ) {
      return true;
    }
    return false;
  });
}
