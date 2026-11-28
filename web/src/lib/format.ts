import { jsonEquals } from "../../../src/engine/json-pointer.js";
import type {
  AssertionResult,
  CaseReport,
  JsonValue,
  ObservedValue,
} from "../../../src/types.js";

export const ABSENT_VALUE_LABEL = "Field absent";

export function formatPathLabel(path: string): string {
  return path === "" ? "(root)" : path;
}

export function formatJsonDisplay(value: JsonValue): string {
  if (value !== null && typeof value === "object") {
    return JSON.stringify(value, null, 2);
  }
  return JSON.stringify(value);
}

export function formatObservedValue(observed: ObservedValue): string {
  if (!observed.present) {
    return ABSENT_VALUE_LABEL;
  }
  return formatJsonDisplay(observed.value);
}

export function formatExpectedValue(assertion: AssertionResult): string {
  if (assertion.type === "equals") {
    return formatJsonDisplay(assertion.expected);
  }
  if (assertion.type === "absent") {
    return ABSENT_VALUE_LABEL;
  }
  return "Valid JSON Schema (draft-07)";
}

export function formatDuration(ms: number): string {
  return `${ms} ms`;
}

export interface AlignedAssertion {
  readonly key: string;
  readonly type: AssertionResult["type"];
  readonly path: string;
  readonly baseline?: AssertionResult;
  readonly candidate?: AssertionResult;
  readonly changed: boolean;
  readonly expectationChanged: boolean;
}

function buildAssertionKeys(
  assertions: readonly AssertionResult[],
): Array<{ readonly key: string; readonly assertion: AssertionResult }> {
  const counts = new Map<string, number>();
  return assertions.map((assertion) => {
    const baseKey = `${assertion.type}:${assertion.path}`;
    const seen = counts.get(baseKey) ?? 0;
    counts.set(baseKey, seen + 1);
    return {
      key: `${baseKey}#${seen}`,
      assertion,
    };
  });
}

function observedValuesEqual(
  left: ObservedValue,
  right: ObservedValue,
): boolean {
  if (left.present !== right.present) {
    return false;
  }
  if (!left.present || !right.present) {
    return true;
  }
  return jsonEquals(left.value, right.value);
}

function didExpectationChange(
  left?: AssertionResult,
  right?: AssertionResult,
): boolean {
  return (
    left?.type === "equals" &&
    right?.type === "equals" &&
    !jsonEquals(left.expected, right.expected)
  );
}

function assertionsDiffer(
  left?: AssertionResult,
  right?: AssertionResult,
): boolean {
  if (left === undefined || right === undefined) {
    return true;
  }
  if (left.type !== right.type || left.passed !== right.passed) {
    return true;
  }
  if (didExpectationChange(left, right)) {
    return true;
  }
  if (left.type === "schema" && right.type === "schema") {
    return JSON.stringify(left.errors) !== JSON.stringify(right.errors);
  }
  if (
    (left.type === "equals" && right.type === "equals") ||
    (left.type === "absent" && right.type === "absent")
  ) {
    return !observedValuesEqual(left.actual, right.actual);
  }
  return false;
}

export function alignCaseAssertions(
  baseline?: CaseReport,
  candidate?: CaseReport,
): AlignedAssertion[] {
  const baselineEntries = buildAssertionKeys(baseline?.assertions ?? []);
  const candidateEntries = buildAssertionKeys(candidate?.assertions ?? []);
  const candidateByKey = new Map(
    candidateEntries.map((entry) => [entry.key, entry.assertion]),
  );
  const visited = new Set<string>();
  const aligned: AlignedAssertion[] = [];

  for (const entry of baselineEntries) {
    visited.add(entry.key);
    const matchingCandidate = candidateByKey.get(entry.key);
    const expectationChanged = didExpectationChange(
      entry.assertion,
      matchingCandidate,
    );
    aligned.push({
      key: entry.key,
      type: entry.assertion.type,
      path: entry.assertion.path,
      baseline: entry.assertion,
      ...(matchingCandidate !== undefined
        ? { candidate: matchingCandidate }
        : {}),
      changed: assertionsDiffer(entry.assertion, matchingCandidate),
      expectationChanged,
    });
  }

  for (const entry of candidateEntries) {
    if (visited.has(entry.key)) {
      continue;
    }
    aligned.push({
      key: entry.key,
      type: entry.assertion.type,
      path: entry.assertion.path,
      candidate: entry.assertion,
      changed: true,
      expectationChanged: false,
    });
  }

  // Show changed or failing assertions first so regressions stand out immediately.
  return aligned.sort((a, b) => {
    const score = (item: AlignedAssertion): number => {
      if (item.changed) {
        return 0;
      }
      if (item.candidate?.passed === false || item.baseline?.passed === false) {
        return 1;
      }
      return 2;
    };
    return score(a) - score(b);
  });
}
