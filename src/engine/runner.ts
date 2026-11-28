import type {
  AssertionResult,
  BenchmarkReport,
  CaseReport,
  Suite,
} from "../types.js";
import {
  postJson,
  sanitizeUrlForDisplay,
  type HttpClientFn,
} from "../transport/http-client.js";
import { evaluateAssertions } from "./assertions.js";

export interface RunSuiteOptions {
  readonly suite: Suite;
  readonly suitePath: string;
  readonly targetUrl: string;
  readonly timeoutMs: number;
  readonly executeRequest?: HttpClientFn;
}

export async function runSuite(
  options: RunSuiteOptions,
): Promise<BenchmarkReport> {
  const executeRequest = options.executeRequest ?? postJson;
  const runStart = performance.now();
  const caseReports: CaseReport[] = [];

  let passed = 0;
  let failed = 0;
  let errorCount = 0;

  for (const testCase of options.suite.cases) {
    const result = await executeRequest({
      url: options.targetUrl,
      input: testCase.input,
      timeoutMs: options.timeoutMs,
    });

    if (!result.ok) {
      errorCount += 1;
      caseReports.push({
        id: testCase.id,
        status: "error",
        durationMs: result.durationMs,
        ...(result.statusCode !== undefined
          ? { httpStatus: result.statusCode }
          : {}),
        assertions: [],
        error: result.error,
      });
      continue;
    }

    let assertions: AssertionResult[];
    try {
      assertions = evaluateAssertions(result.body, testCase.assertions);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errorCount += 1;
      caseReports.push({
        id: testCase.id,
        status: "error",
        durationMs: result.durationMs,
        httpStatus: result.statusCode,
        assertions: [],
        error: {
          kind: "schema_evaluation",
          statusCode: result.statusCode,
          message,
        },
      });
      continue;
    }

    const allPassed = assertions.every((assertion) => assertion.passed);

    if (allPassed) {
      passed += 1;
    } else {
      failed += 1;
    }

    caseReports.push({
      id: testCase.id,
      status: allPassed ? "passed" : "failed",
      durationMs: result.durationMs,
      httpStatus: result.statusCode,
      assertions,
    });
  }

  const totalDurationMs = Math.max(
    0,
    Number((performance.now() - runStart).toFixed(1)),
  );

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    suite: {
      path: options.suitePath,
      version: options.suite.version,
    },
    target: {
      url: sanitizeUrlForDisplay(options.targetUrl),
    },
    summary: {
      total: caseReports.length,
      passed,
      failed,
      error: errorCount,
      durationMs: totalDurationMs,
    },
    cases: caseReports,
  };
}
