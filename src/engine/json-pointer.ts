import type { JsonValue, ObservedValue } from "../types.js";

const ARRAY_INDEX_PATTERN = /^(0|[1-9][0-9]*)$/;
const INVALID_ESCAPE_PATTERN = /~(?![01])/;

export function validateJsonPointer(pointer: string): string | null {
  if (pointer === "") {
    return null;
  }

  if (!pointer.startsWith("/")) {
    return `must be "" (root) or start with "/"`;
  }

  if (INVALID_ESCAPE_PATTERN.test(pointer)) {
    return `contains an invalid escape sequence (only "~0" and "~1" are valid per RFC 6901)`;
  }

  return null;
}

export function parseJsonPointer(pointer: string): string[] {
  const error = validateJsonPointer(pointer);
  if (error !== null) {
    throw new Error(`Invalid JSON Pointer ${JSON.stringify(pointer)}: ${error}`);
  }

  if (pointer === "") {
    return [];
  }

  return pointer
    .slice(1)
    .split("/")
    .map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"));
}

export function resolveJsonPointer(
  document: JsonValue,
  pointer: string,
): ObservedValue {
  const tokens = parseJsonPointer(pointer);
  let current: JsonValue = document;

  for (const token of tokens) {
    if (current === null || typeof current !== "object") {
      return { present: false };
    }

    if (Array.isArray(current)) {
      if (!ARRAY_INDEX_PATTERN.test(token)) {
        return { present: false };
      }

      const index = Number(token);
      if (!Number.isSafeInteger(index) || index >= current.length) {
        return { present: false };
      }

      const next = current[index];
      if (next === undefined) {
        return { present: false };
      }
      current = next;
    } else {
      if (!Object.prototype.hasOwnProperty.call(current, token)) {
        return { present: false };
      }

      const next = current[token];
      if (next === undefined) {
        return { present: false };
      }
      current = next;
    }
  }

  return { present: true, value: current };
}

export function jsonEquals(left: JsonValue, right: JsonValue): boolean {
  if (left === right) {
    return true;
  }

  if (left === null || right === null) {
    return false;
  }

  if (typeof left !== "object" || typeof right !== "object") {
    return false;
  }

  if (Array.isArray(left) !== Array.isArray(right)) {
    return false;
  }

  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) {
      return false;
    }
    for (let i = 0; i < left.length; i += 1) {
      if (!jsonEquals(left[i]!, right[i]!)) {
        return false;
      }
    }
    return true;
  }

  const leftObj = left as Record<string, JsonValue>;
  const rightObj = right as Record<string, JsonValue>;
  const leftKeys = Object.keys(leftObj);
  const rightKeys = Object.keys(rightObj);

  if (leftKeys.length !== rightKeys.length) {
    return false;
  }

  for (const key of leftKeys) {
    if (!Object.prototype.hasOwnProperty.call(rightObj, key)) {
      return false;
    }
    if (!jsonEquals(leftObj[key]!, rightObj[key]!)) {
      return false;
    }
  }

  return true;
}

export function formatJsonValue(value: JsonValue): string {
  return JSON.stringify(value);
}

export function formatPointerLabel(pointer: string): string {
  return pointer === "" ? `"" (root)` : pointer;
}
