import { readFile } from "node:fs/promises";
import type {
  Assertion,
  JsonObject,
  JsonValue,
  Suite,
  SuiteCase,
} from "../types.js";
import { validateJsonPointer } from "./json-pointer.js";
import { validateAndCompileSchema } from "./schema.js";

const SUITE_ALLOWED_KEYS = new Set(["version", "cases"]);
const CASE_ALLOWED_KEYS = new Set(["id", "input", "assertions"]);
const EQUALS_ALLOWED_KEYS = new Set(["type", "path", "expected"]);
const ABSENT_ALLOWED_KEYS = new Set(["type", "path"]);
const SCHEMA_ALLOWED_KEYS = new Set(["type", "schema"]);

export class SuiteValidationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Invalid suite:\n${issues.map((issue) => `  - ${issue}`).join("\n")}`);
    this.name = "SuiteValidationError";
    this.issues = issues;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null) {
    return true;
  }
  switch (typeof value) {
    case "boolean":
    case "string":
      return true;
    case "number":
      return Number.isFinite(value);
    case "object": {
      if (Array.isArray(value)) {
        return value.every((item) => isJsonValue(item));
      }
      return Object.values(value).every((item) => isJsonValue(item));
    }
    default:
      return false;
  }
}

function checkUnknownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  prefix: string,
  issues: string[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      issues.push(`${prefix}: unexpected property ${JSON.stringify(key)}`);
    }
  }
}

function validateAssertion(
  raw: unknown,
  location: string,
  issues: string[],
): Assertion | null {
  if (!isPlainObject(raw)) {
    issues.push(`${location}: must be a JSON object`);
    return null;
  }

  const assertionType = raw["type"];
  if (
    assertionType !== "equals" &&
    assertionType !== "absent" &&
    assertionType !== "schema"
  ) {
    issues.push(
      `${location}.type: must be "equals", "absent", or "schema" (got ${JSON.stringify(assertionType)})`,
    );
    return null;
  }

  if (assertionType === "schema") {
    checkUnknownKeys(raw, SCHEMA_ALLOWED_KEYS, location, issues);
    if (!Object.prototype.hasOwnProperty.call(raw, "schema")) {
      issues.push(`${location}.schema: is required for "schema" assertions`);
      return null;
    }
    const rawSchema = raw["schema"];
    if (!isPlainObject(rawSchema) || !isJsonValue(rawSchema)) {
      issues.push(
        `${location}.schema: must be a valid JSON object representing a JSON Schema draft-07 schema`,
      );
      return null;
    }
    const schemaObj = rawSchema as JsonObject;
    if (!validateAndCompileSchema(schemaObj, `${location}.schema`, issues)) {
      return null;
    }
    return {
      type: "schema",
      schema: schemaObj,
    };
  }

  const rawPath = raw["path"];
  if (typeof rawPath !== "string") {
    issues.push(`${location}.path: must be a string`);
  } else {
    const pointerError = validateJsonPointer(rawPath);
    if (pointerError !== null) {
      issues.push(`${location}.path: ${pointerError}`);
    }
  }

  if (assertionType === "equals") {
    checkUnknownKeys(raw, EQUALS_ALLOWED_KEYS, location, issues);
    if (!Object.prototype.hasOwnProperty.call(raw, "expected")) {
      issues.push(`${location}.expected: is required for "equals" assertions`);
      return null;
    }
    const expected = raw["expected"];
    if (!isJsonValue(expected)) {
      issues.push(`${location}.expected: must be a valid JSON value`);
      return null;
    }
    if (typeof rawPath !== "string" || validateJsonPointer(rawPath) !== null) {
      return null;
    }
    return {
      type: "equals",
      path: rawPath,
      expected,
    };
  }

  checkUnknownKeys(raw, ABSENT_ALLOWED_KEYS, location, issues);
  if (typeof rawPath !== "string" || validateJsonPointer(rawPath) !== null) {
    return null;
  }
  return {
    type: "absent",
    path: rawPath,
  };
}

export function validateSuite(raw: unknown): Suite {
  const issues: string[] = [];

  if (!isPlainObject(raw)) {
    throw new SuiteValidationError(["Suite root must be a JSON object"]);
  }

  checkUnknownKeys(raw, SUITE_ALLOWED_KEYS, "suite", issues);

  if (raw["version"] !== 1) {
    issues.push(
      `suite.version: must be 1 (got ${JSON.stringify(raw["version"])})`,
    );
  }

  const rawCases = raw["cases"];
  if (!Array.isArray(rawCases) || rawCases.length === 0) {
    issues.push("suite.cases: must be a non-empty array");
    throw new SuiteValidationError(issues);
  }

  const seenIds = new Set<string>();
  const validatedCases: SuiteCase[] = [];

  for (let i = 0; i < rawCases.length; i += 1) {
    const caseLoc = `cases[${i}]`;
    const rawCase = rawCases[i];

    if (!isPlainObject(rawCase)) {
      issues.push(`${caseLoc}: must be a JSON object`);
      continue;
    }

    checkUnknownKeys(rawCase, CASE_ALLOWED_KEYS, caseLoc, issues);

    const rawId = rawCase["id"];
    let validId: string | null = null;
    if (typeof rawId !== "string" || rawId.trim().length === 0) {
      issues.push(`${caseLoc}.id: must be a non-empty string`);
    } else if (seenIds.has(rawId)) {
      issues.push(`${caseLoc}.id: duplicate case id ${JSON.stringify(rawId)}`);
    } else {
      seenIds.add(rawId);
      validId = rawId;
    }

    const hasInput = Object.prototype.hasOwnProperty.call(rawCase, "input");
    const rawInput = rawCase["input"];
    if (!hasInput) {
      issues.push(`${caseLoc}.input: is required`);
    } else if (!isJsonValue(rawInput)) {
      issues.push(`${caseLoc}.input: must be a valid JSON value`);
    }

    const rawAssertions = rawCase["assertions"];
    const validatedAssertions: Assertion[] = [];
    if (!Array.isArray(rawAssertions) || rawAssertions.length === 0) {
      issues.push(`${caseLoc}.assertions: must be a non-empty array`);
    } else {
      for (let j = 0; j < rawAssertions.length; j += 1) {
        const assertion = validateAssertion(
          rawAssertions[j],
          `${caseLoc}.assertions[${j}]`,
          issues,
        );
        if (assertion !== null) {
          validatedAssertions.push(assertion);
        }
      }
    }

    if (
      validId !== null &&
      hasInput &&
      isJsonValue(rawInput) &&
      validatedAssertions.length > 0
    ) {
      validatedCases.push({
        id: validId,
        input: rawInput,
        assertions: validatedAssertions,
      });
    }
  }

  if (issues.length > 0) {
    throw new SuiteValidationError(issues);
  }

  return {
    version: 1,
    cases: validatedCases,
  };
}

export async function loadSuiteFromFile(filePath: string): Promise<Suite> {
  let content: string;
  try {
    content = await readFile(filePath, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SuiteValidationError([
      `Unable to read suite file ${JSON.stringify(filePath)}: ${message}`,
    ]);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new SuiteValidationError([
      `Suite file ${JSON.stringify(filePath)} is not valid JSON: ${message}`,
    ]);
  }

  return validateSuite(parsed);
}
