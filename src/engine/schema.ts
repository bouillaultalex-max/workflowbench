import { Ajv, type ErrorObject, type ValidateFunction } from "ajv";
import type {
  JsonObject,
  JsonValue,
  SchemaAssertionResult,
  SchemaViolation,
} from "../types.js";
import {
  formatPointerLabel,
  validateJsonPointer,
} from "./json-pointer.js";

const ALLOWED_DRAFT07_META_SCHEMAS = new Set([
  "http://json-schema.org/draft-07/schema",
  "http://json-schema.org/draft-07/schema#",
]);

const SCHEMA_MAP_KEYWORDS = [
  "properties",
  "patternProperties",
  "definitions",
  "$defs",
] as const;

const SINGLE_SCHEMA_KEYWORDS = [
  "additionalProperties",
  "additionalItems",
  "contains",
  "propertyNames",
  "not",
  "if",
  "then",
  "else",
] as const;

const SCHEMA_ARRAY_KEYWORDS = ["allOf", "anyOf", "oneOf"] as const;

const compiledSchemaCache = new WeakMap<JsonObject, ValidateFunction>();

export class SchemaEvaluationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SchemaEvaluationError";
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function createDraft07Validator(): Ajv {
  return new Ajv({
    allErrors: true,
    strict: false,
    validateSchema: true,
    coerceTypes: false,
    useDefaults: false,
    removeAdditional: false,
    validateFormats: false,
  });
}

function validateLocalRef(
  rawRef: unknown,
  location: string,
  issues: string[],
): void {
  if (typeof rawRef !== "string") {
    issues.push(`${location}.$ref: must be a string`);
    return;
  }

  if (rawRef === "#") {
    return;
  }

  if (!rawRef.startsWith("#/")) {
    issues.push(
      `${location}.$ref: external or non-pointer reference ${JSON.stringify(rawRef)} is not allowed; only local JSON Pointer references ("#" or "#/<pointer>") within the schema are supported`,
    );
    return;
  }

  let decodedPointer: string;
  try {
    decodedPointer = decodeURIComponent(rawRef.slice(1));
  } catch {
    issues.push(
      `${location}.$ref: invalid URI percent-encoding in local reference ${JSON.stringify(rawRef)}`,
    );
    return;
  }

  const pointerError = validateJsonPointer(decodedPointer);
  if (pointerError !== null) {
    issues.push(
      `${location}.$ref: invalid local JSON Pointer ${JSON.stringify(rawRef)} (${pointerError})`,
    );
  }
}

function walkSchemaNode(
  node: unknown,
  location: string,
  issues: string[],
): void {
  if (!isPlainObject(node)) {
    return;
  }

  if (Object.prototype.hasOwnProperty.call(node, "$async")) {
    issues.push(
      `${location}.$async: asynchronous JSON Schemas ("$async") are not supported`,
    );
  }

  if (Object.prototype.hasOwnProperty.call(node, "$ref")) {
    validateLocalRef(node["$ref"], location, issues);
  }

  for (const keyword of SCHEMA_MAP_KEYWORDS) {
    const mapValue = node[keyword];
    if (isPlainObject(mapValue)) {
      for (const [key, subschema] of Object.entries(mapValue)) {
        walkSchemaNode(subschema, `${location}.${keyword}[${JSON.stringify(key)}]`, issues);
      }
    }
  }

  for (const keyword of SINGLE_SCHEMA_KEYWORDS) {
    if (Object.prototype.hasOwnProperty.call(node, keyword)) {
      walkSchemaNode(node[keyword], `${location}.${keyword}`, issues);
    }
  }

  for (const keyword of SCHEMA_ARRAY_KEYWORDS) {
    const listValue = node[keyword];
    if (Array.isArray(listValue)) {
      for (let i = 0; i < listValue.length; i += 1) {
        walkSchemaNode(listValue[i], `${location}.${keyword}[${i}]`, issues);
      }
    }
  }

  if (Object.prototype.hasOwnProperty.call(node, "items")) {
    const itemsValue = node["items"];
    if (Array.isArray(itemsValue)) {
      for (let i = 0; i < itemsValue.length; i += 1) {
        walkSchemaNode(itemsValue[i], `${location}.items[${i}]`, issues);
      }
    } else {
      walkSchemaNode(itemsValue, `${location}.items`, issues);
    }
  }

  const dependencies = node["dependencies"];
  if (isPlainObject(dependencies)) {
    for (const [key, depValue] of Object.entries(dependencies)) {
      if (!Array.isArray(depValue)) {
        walkSchemaNode(
          depValue,
          `${location}.dependencies[${JSON.stringify(key)}]`,
          issues,
        );
      }
    }
  }
}

export function validateAndCompileSchema(
  schema: JsonObject,
  location: string,
  issues: string[],
): boolean {
  const initialIssueCount = issues.length;

  if (Object.prototype.hasOwnProperty.call(schema, "$schema")) {
    const rawMeta = schema["$schema"];
    if (
      typeof rawMeta !== "string" ||
      !ALLOWED_DRAFT07_META_SCHEMAS.has(rawMeta)
    ) {
      issues.push(
        `${location}.$schema: unsupported schema dialect ${JSON.stringify(rawMeta)}; only JSON Schema draft-07 ("http://json-schema.org/draft-07/schema#") is supported`,
      );
    }
  }

  walkSchemaNode(schema, location, issues);

  if (issues.length > initialIssueCount) {
    return false;
  }

  try {
    const ajv = createDraft07Validator();
    const validator = ajv.compile(schema);
    if ("$async" in validator && validator.$async === true) {
      issues.push(
        `${location}: asynchronous JSON Schemas ("$async") are not supported`,
      );
      return false;
    }
    compiledSchemaCache.set(schema, validator);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    issues.push(`${location}: invalid JSON Schema draft-07: ${message}`);
    return false;
  }
}

function getOrCompileSchema(schema: JsonObject): ValidateFunction {
  const cached = compiledSchemaCache.get(schema);
  if (cached !== undefined) {
    return cached;
  }

  const issues: string[] = [];
  if (!validateAndCompileSchema(schema, "schema", issues)) {
    throw new Error(issues.join("; "));
  }

  const compiled = compiledSchemaCache.get(schema);
  if (compiled === undefined) {
    throw new Error("Schema validator compilation did not produce a validator");
  }
  return compiled;
}

function formatAjvError(error: ErrorObject): SchemaViolation {
  const path = error.instancePath;
  const keyword = error.keyword;
  let message = error.message ?? `failed "${keyword}" constraint`;

  if (keyword === "additionalProperties") {
    const extraProp = (error.params as { additionalProperty?: unknown })
      .additionalProperty;
    if (typeof extraProp === "string") {
      message = `${message} (unexpected property ${JSON.stringify(extraProp)})`;
    }
  } else if (keyword === "enum") {
    const allowed = (error.params as { allowedValues?: unknown }).allowedValues;
    if (Array.isArray(allowed)) {
      message = `${message}: ${allowed.map((v) => JSON.stringify(v)).join(", ")}`;
    }
  }

  return {
    path,
    keyword,
    message,
  };
}

export function evaluateSchemaAssertion(
  responseBody: JsonValue,
  schema: JsonObject,
): SchemaAssertionResult {
  const validator = getOrCompileSchema(schema);
  let valid: boolean;
  try {
    const outcome: unknown = validator(responseBody);
    if (outcome instanceof Promise) {
      outcome.catch(() => {});
      throw new SchemaEvaluationError(
        "Asynchronous JSON Schema validators are not supported",
      );
    }
    valid = Boolean(outcome);
  } catch (error) {
    if (error instanceof SchemaEvaluationError) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new SchemaEvaluationError(`Schema evaluation failed: ${message}`);
  }

  if (valid) {
    return {
      type: "schema",
      path: "",
      passed: true,
      errors: [],
      message: "Response matches JSON Schema (draft-07)",
    };
  }

  const violations = (validator.errors ?? []).map(formatAjvError);
  const summary = violations
    .map(
      (v) => `${formatPointerLabel(v.path)} (${v.keyword}): ${v.message}`,
    )
    .join("; ");

  return {
    type: "schema",
    path: "",
    passed: false,
    errors: violations,
    message: `Response failed JSON Schema validation: ${summary}`,
  };
}
