import type { CaseError, JsonValue } from "../types.js";

export interface HttpRequestOptions {
  readonly url: string;
  readonly input: JsonValue;
  readonly timeoutMs: number;
}

export type HttpCallResult =
  | {
      readonly ok: true;
      readonly statusCode: number;
      readonly body: JsonValue;
      readonly durationMs: number;
    }
  | {
      readonly ok: false;
      readonly error: CaseError;
      readonly statusCode?: number;
      readonly durationMs: number;
    };

export type HttpClientFn = (
  options: HttpRequestOptions,
) => Promise<HttpCallResult>;

export function validateTargetUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid target URL");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported URL protocol ${JSON.stringify(parsed.protocol)}; only "http:" and "https:" are supported`,
    );
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error("Target URL must not include embedded credentials");
  }

  return parsed;
}

export function sanitizeUrlForDisplay(rawUrl: string): string {
  const parsed = validateTargetUrl(rawUrl);
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

function measureMs(startTime: number): number {
  return Math.max(0, Number((performance.now() - startTime).toFixed(1)));
}

function formatErrorDiagnostic(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }

  const cause = (error as { cause?: unknown }).cause;
  if (cause instanceof Error) {
    const code = (cause as { code?: unknown }).code;
    if (typeof code === "string" && !cause.message.includes(code)) {
      return `${error.message}: ${code} (${cause.message})`;
    }
    return `${error.message}: ${cause.message}`;
  }

  return error.message;
}

async function cancelBodySafely(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Ignore cancellation errors on aborted or closed streams.
  }
}

export async function postJson(
  options: HttpRequestOptions,
): Promise<HttpCallResult> {
  const startTime = performance.now();
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs);

  try {
    const response = await fetch(options.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(options.input),
      redirect: "manual",
      signal: controller.signal,
    });

    if (response.status >= 300 && response.status < 400) {
      await cancelBodySafely(response);
      return {
        ok: false,
        statusCode: response.status,
        durationMs: measureMs(startTime),
        error: {
          kind: "redirect",
          statusCode: response.status,
          message: `Unexpected HTTP redirect (HTTP ${response.status})`,
        },
      };
    }

    if (response.status < 200 || response.status >= 300) {
      const statusText = response.statusText ? ` ${response.statusText}` : "";
      await cancelBodySafely(response);
      return {
        ok: false,
        statusCode: response.status,
        durationMs: measureMs(startTime),
        error: {
          kind: "http_status",
          statusCode: response.status,
          message: `HTTP ${response.status}${statusText}`,
        },
      };
    }

    const rawBody = await response.text();
    if (rawBody.trim().length === 0) {
      return {
        ok: false,
        statusCode: response.status,
        durationMs: measureMs(startTime),
        error: {
          kind: "invalid_json",
          statusCode: response.status,
          message: "Response body is empty; expected valid JSON",
        },
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch (parseError) {
      return {
        ok: false,
        statusCode: response.status,
        durationMs: measureMs(startTime),
        error: {
          kind: "invalid_json",
          statusCode: response.status,
          message: `Invalid JSON response: ${formatErrorDiagnostic(parseError)}`,
        },
      };
    }

    return {
      ok: true,
      statusCode: response.status,
      body: parsed as JsonValue,
      durationMs: measureMs(startTime),
    };
  } catch (error) {
    if (timedOut) {
      return {
        ok: false,
        durationMs: measureMs(startTime),
        error: {
          kind: "timeout",
          message: `Request timed out after ${options.timeoutMs} ms`,
        },
      };
    }

    return {
      ok: false,
      durationMs: measureMs(startTime),
      error: {
        kind: "network",
        message: formatErrorDiagnostic(error),
      },
    };
  } finally {
    clearTimeout(timer);
  }
}
