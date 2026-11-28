import type {
  AssertionResult,
  BenchmarkReport,
  CaseError,
  CaseErrorKind,
  CaseReport,
  CaseStatus,
  JsonValue,
  ObservedValue,
  SchemaViolation,
} from "../../../src/types.js";

export type ReportParseErrorKind =
  | "empty"
  | "invalid_json"
  | "unsupported_version"
  | "invalid_structure";

export type ReportParseResult =
  | { readonly ok: true; readonly report: BenchmarkReport }
  | {
      readonly ok: false;
      readonly kind: ReportParseErrorKind;
      readonly message: string;
    };

const VALID_CASE_STATUSES = new Set<CaseStatus>(["passed", "failed", "error"]);
const VALID_ERROR_KINDS = new Set<CaseErrorKind>([
  "network",
  "timeout",
  "redirect",
  "http_status",
  "invalid_json",
  "schema_evaluation",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function parseObservedValue(raw: unknown): ObservedValue | null {
  if (!isPlainObject(raw) || typeof raw["present"] !== "boolean") {
    return null;
  }
  if (raw["present"] === false) {
    return { present: false };
  }
  if (!Object.prototype.hasOwnProperty.call(raw, "value")) {
    return null;
  }
  return {
    present: true,
    value: raw["value"] as JsonValue,
  };
}

function parseSchemaViolations(raw: unknown): SchemaViolation[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const violations: SchemaViolation[] = [];
  for (const item of raw) {
    if (
      !isPlainObject(item) ||
      typeof item["path"] !== "string" ||
      typeof item["keyword"] !== "string" ||
      typeof item["message"] !== "string"
    ) {
      return null;
    }
    violations.push({
      path: item["path"],
      keyword: item["keyword"],
      message: item["message"],
    });
  }
  return violations;
}

function parseAssertionResult(raw: unknown): AssertionResult | null {
  if (
    !isPlainObject(raw) ||
    typeof raw["type"] !== "string" ||
    typeof raw["path"] !== "string" ||
    typeof raw["passed"] !== "boolean" ||
    typeof raw["message"] !== "string"
  ) {
    return null;
  }

  if (raw["type"] === "equals") {
    if (!Object.prototype.hasOwnProperty.call(raw, "expected")) {
      return null;
    }
    const actual = parseObservedValue(raw["actual"]);
    if (actual === null) {
      return null;
    }
    return {
      type: "equals",
      path: raw["path"],
      passed: raw["passed"],
      expected: raw["expected"] as JsonValue,
      actual,
      message: raw["message"],
    };
  }

  if (raw["type"] === "absent") {
    const actual = parseObservedValue(raw["actual"]);
    if (actual === null) {
      return null;
    }
    return {
      type: "absent",
      path: raw["path"],
      passed: raw["passed"],
      actual,
      message: raw["message"],
    };
  }

  if (raw["type"] === "schema" && raw["path"] === "") {
    const errors = parseSchemaViolations(raw["errors"]);
    if (errors === null) {
      return null;
    }
    return {
      type: "schema",
      path: "",
      passed: raw["passed"],
      errors,
      message: raw["message"],
    };
  }

  return null;
}

function parseCaseError(raw: unknown): CaseError | null {
  if (
    !isPlainObject(raw) ||
    typeof raw["kind"] !== "string" ||
    !VALID_ERROR_KINDS.has(raw["kind"] as CaseErrorKind) ||
    typeof raw["message"] !== "string"
  ) {
    return null;
  }
  const statusCode = raw["statusCode"];
  if (statusCode !== undefined && !isNonNegativeNumber(statusCode)) {
    return null;
  }
  return {
    kind: raw["kind"] as CaseErrorKind,
    message: raw["message"],
    ...(statusCode !== undefined ? { statusCode } : {}),
  };
}

function parseCaseReport(raw: unknown, index: number): CaseReport | string {
  if (!isPlainObject(raw)) {
    return `cases[${index}] must be an object.`;
  }
  if (typeof raw["id"] !== "string" || raw["id"].trim().length === 0) {
    return `cases[${index}].id must be a non-empty string.`;
  }
  if (
    typeof raw["status"] !== "string" ||
    !VALID_CASE_STATUSES.has(raw["status"] as CaseStatus)
  ) {
    return `cases[${index}].status must be "passed", "failed", or "error".`;
  }
  if (!isNonNegativeNumber(raw["durationMs"])) {
    return `cases[${index}].durationMs must be a non-negative number.`;
  }
  const httpStatus = raw["httpStatus"];
  if (httpStatus !== undefined && !isNonNegativeNumber(httpStatus)) {
    return `cases[${index}].httpStatus must be a non-negative number when present.`;
  }
  if (!Array.isArray(raw["assertions"])) {
    return `cases[${index}].assertions must be an array.`;
  }

  const assertions: AssertionResult[] = [];
  for (let j = 0; j < raw["assertions"].length; j += 1) {
    const parsedAssertion = parseAssertionResult(raw["assertions"][j]);
    if (parsedAssertion === null) {
      return `cases[${index}].assertions[${j}] has an invalid assertion structure.`;
    }
    assertions.push(parsedAssertion);
  }

  let error: CaseError | undefined;
  if (raw["error"] !== undefined) {
    const parsedError = parseCaseError(raw["error"]);
    if (parsedError === null) {
      return `cases[${index}].error has an invalid error structure.`;
    }
    error = parsedError;
  }

  return {
    id: raw["id"],
    status: raw["status"] as CaseStatus,
    durationMs: raw["durationMs"],
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    assertions,
    ...(error !== undefined ? { error } : {}),
  };
}

export function parseReportJson(rawText: string): ReportParseResult {
  if (rawText.trim().length === 0) {
    return {
      ok: false,
      kind: "empty",
      message: "The selected file is empty. Provide a WorkflowBench v1 JSON report.",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      kind: "invalid_json",
      message: `Invalid JSON file: ${detail}`,
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      kind: "invalid_structure",
      message: "Report root must be a JSON object.",
    };
  }

  if (parsed["version"] !== 1) {
    const versionDisplay =
      parsed["version"] === undefined
        ? "missing"
        : JSON.stringify(parsed["version"]);
    return {
      ok: false,
      kind: "unsupported_version",
      message: `Unsupported report version (${versionDisplay}). This viewer only supports WorkflowBench report version 1.`,
    };
  }

  if (typeof parsed["generatedAt"] !== "string") {
    return {
      ok: false,
      kind: "invalid_structure",
      message: 'Missing or invalid "generatedAt" timestamp string.',
    };
  }

  const rawSuite = parsed["suite"];
  if (
    !isPlainObject(rawSuite) ||
    typeof rawSuite["path"] !== "string" ||
    rawSuite["version"] !== 1
  ) {
    return {
      ok: false,
      kind: "invalid_structure",
      message: 'Missing or invalid "suite" metadata (expected { path, version: 1 }).',
    };
  }

  const rawTarget = parsed["target"];
  if (!isPlainObject(rawTarget) || typeof rawTarget["url"] !== "string") {
    return {
      ok: false,
      kind: "invalid_structure",
      message: 'Missing or invalid "target" metadata (expected { url }).',
    };
  }

  const rawSummary = parsed["summary"];
  if (
    !isPlainObject(rawSummary) ||
    !isNonNegativeNumber(rawSummary["total"]) ||
    !isNonNegativeNumber(rawSummary["passed"]) ||
    !isNonNegativeNumber(rawSummary["failed"]) ||
    !isNonNegativeNumber(rawSummary["error"]) ||
    !isNonNegativeNumber(rawSummary["durationMs"])
  ) {
    return {
      ok: false,
      kind: "invalid_structure",
      message: 'Missing or invalid "summary" counters.',
    };
  }

  const rawCases = parsed["cases"];
  if (!Array.isArray(rawCases)) {
    return {
      ok: false,
      kind: "invalid_structure",
      message: 'Missing or invalid "cases" array.',
    };
  }

  const cases: CaseReport[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < rawCases.length; i += 1) {
    const caseOrError = parseCaseReport(rawCases[i], i);
    if (typeof caseOrError === "string") {
      return {
        ok: false,
        kind: "invalid_structure",
        message: caseOrError,
      };
    }
    if (seenIds.has(caseOrError.id)) {
      return {
        ok: false,
        kind: "invalid_structure",
        message: `Duplicate case id ${JSON.stringify(caseOrError.id)} in report.`,
      };
    }
    seenIds.add(caseOrError.id);
    cases.push(caseOrError);
  }

  return {
    ok: true,
    report: {
      version: 1,
      generatedAt: parsed["generatedAt"],
      suite: {
        path: rawSuite["path"],
        version: 1,
      },
      target: {
        url: rawTarget["url"],
      },
      summary: {
        total: rawSummary["total"],
        passed: rawSummary["passed"],
        failed: rawSummary["failed"],
        error: rawSummary["error"],
        durationMs: rawSummary["durationMs"],
      },
      cases,
    },
  };
}
