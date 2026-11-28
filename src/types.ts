export type JsonPrimitive = null | boolean | number | string;
export type JsonArray = JsonValue[];
export type JsonObject = { [key: string]: JsonValue };
export type JsonValue = JsonPrimitive | JsonArray | JsonObject;

export interface EqualsAssertion {
  readonly type: "equals";
  readonly path: string;
  readonly expected: JsonValue;
}

export interface AbsentAssertion {
  readonly type: "absent";
  readonly path: string;
}

export interface SchemaAssertion {
  readonly type: "schema";
  readonly schema: JsonObject;
}

export type Assertion = EqualsAssertion | AbsentAssertion | SchemaAssertion;

export interface SuiteCase {
  readonly id: string;
  readonly input: JsonValue;
  readonly assertions: readonly Assertion[];
}

export interface Suite {
  readonly version: 1;
  readonly cases: readonly SuiteCase[];
}

export type ObservedValue =
  | { readonly present: true; readonly value: JsonValue }
  | { readonly present: false };

export interface EqualsAssertionResult {
  readonly type: "equals";
  readonly path: string;
  readonly passed: boolean;
  readonly expected: JsonValue;
  readonly actual: ObservedValue;
  readonly message: string;
}

export interface AbsentAssertionResult {
  readonly type: "absent";
  readonly path: string;
  readonly passed: boolean;
  readonly actual: ObservedValue;
  readonly message: string;
}

export interface SchemaViolation {
  readonly path: string;
  readonly keyword: string;
  readonly message: string;
}

export interface SchemaAssertionResult {
  readonly type: "schema";
  readonly path: "";
  readonly passed: boolean;
  readonly errors: readonly SchemaViolation[];
  readonly message: string;
}

export type AssertionResult =
  | EqualsAssertionResult
  | AbsentAssertionResult
  | SchemaAssertionResult;

export type CaseErrorKind =
  | "network"
  | "timeout"
  | "redirect"
  | "http_status"
  | "invalid_json"
  | "schema_evaluation";

export interface CaseError {
  readonly kind: CaseErrorKind;
  readonly message: string;
  readonly statusCode?: number;
}

export type CaseStatus = "passed" | "failed" | "error";

export interface CaseReport {
  readonly id: string;
  readonly status: CaseStatus;
  readonly durationMs: number;
  readonly httpStatus?: number;
  readonly assertions: readonly AssertionResult[];
  readonly error?: CaseError;
}

export interface ReportSummary {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly error: number;
  readonly durationMs: number;
}

export interface BenchmarkReport {
  readonly version: 1;
  readonly generatedAt: string;
  readonly suite: {
    readonly path: string;
    readonly version: 1;
  };
  readonly target: {
    readonly url: string;
  };
  readonly summary: ReportSummary;
  readonly cases: readonly CaseReport[];
}
