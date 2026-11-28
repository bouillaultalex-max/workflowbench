import type { Assertion, AssertionResult, JsonValue } from "../types.js";
import {
  formatJsonValue,
  formatPointerLabel,
  jsonEquals,
  resolveJsonPointer,
} from "./json-pointer.js";
import { evaluateSchemaAssertion } from "./schema.js";

export function evaluateAssertion(
  responseBody: JsonValue,
  assertion: Assertion,
): AssertionResult {
  if (assertion.type === "schema") {
    return evaluateSchemaAssertion(responseBody, assertion.schema);
  }

  const actual = resolveJsonPointer(responseBody, assertion.path);
  const pathLabel = formatPointerLabel(assertion.path);

  if (assertion.type === "equals") {
    const passed = actual.present && jsonEquals(actual.value, assertion.expected);
    const expectedText = formatJsonValue(assertion.expected);

    let message: string;
    if (passed) {
      message = `Path ${pathLabel} equals ${expectedText}`;
    } else if (!actual.present) {
      message = `Expected path ${pathLabel} to equal ${expectedText}, but path is absent`;
    } else {
      message = `Expected path ${pathLabel} to equal ${expectedText}, but observed ${formatJsonValue(actual.value)}`;
    }

    return {
      type: "equals",
      path: assertion.path,
      passed,
      expected: assertion.expected,
      actual,
      message,
    };
  }

  const passed = !actual.present;
  const message = passed
    ? `Path ${pathLabel} is absent`
    : `Expected path ${pathLabel} to be absent, but observed ${formatJsonValue(actual.value)}`;

  return {
    type: "absent",
    path: assertion.path,
    passed,
    actual,
    message,
  };
}

export function evaluateAssertions(
  responseBody: JsonValue,
  assertions: readonly Assertion[],
): AssertionResult[] {
  return assertions.map((assertion) => evaluateAssertion(responseBody, assertion));
}
