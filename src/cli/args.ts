import { parseArgs } from "node:util";
import { validateTargetUrl } from "../transport/http-client.js";

export const DEFAULT_TIMEOUT_MS = 10_000;
export const MIN_TIMEOUT_MS = 1;
export const MAX_TIMEOUT_MS = 2_147_483_647;

export type ParsedCommand =
  | { readonly kind: "help" }
  | {
      readonly kind: "run";
      readonly suitePath: string;
      readonly targetUrl: string;
      readonly reportPath?: string;
      readonly timeoutMs: number;
    };

export class CliArgumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliArgumentError";
  }
}

export function getUsageText(): string {
  return [
    "WorkflowBench - Contract testing for HTTP JSON workflows",
    "",
    "Usage:",
    "  workflowbench run --suite <path> --url <http(s)-url> [--report <path>] [--timeout <ms>]",
    "  workflowbench --help",
    "",
    "Options:",
    "  --suite <path>    Path to the JSON test suite file (required)",
    "  --url <url>       HTTP or HTTPS workflow endpoint URL (required)",
    "  --report <path>   Path to write the JSON report (optional)",
    `  --timeout <ms>    Per-case timeout in ms (${MIN_TIMEOUT_MS}..${MAX_TIMEOUT_MS}, default: ${DEFAULT_TIMEOUT_MS})`,
    "  -h, --help        Show this help message",
    "",
    "Exit codes:",
    "  0  All cases passed",
    "  1  Run completed with at least one failed or error case",
    "  2  Invalid CLI usage, invalid suite, or report write failure",
  ].join("\n");
}

function parseTimeoutMs(raw: string, flagName: string): number {
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new CliArgumentError(
      `Option ${flagName} must be an integer between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS} ms (got ${JSON.stringify(raw)})`,
    );
  }
  const value = Number(raw);
  if (
    !Number.isSafeInteger(value) ||
    value < MIN_TIMEOUT_MS ||
    value > MAX_TIMEOUT_MS
  ) {
    throw new CliArgumentError(
      `Option ${flagName} must be between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS} ms (got ${JSON.stringify(raw)})`,
    );
  }
  return value;
}

export function parseCliArgs(argv: readonly string[]): ParsedCommand {
  if (argv.length === 0) {
    return { kind: "help" };
  }

  const first = argv[0];
  if (first === "-h" || first === "--help" || first === "help") {
    return { kind: "help" };
  }

  if (first !== "run") {
    throw new CliArgumentError(
      `Unknown command ${JSON.stringify(first)}. Expected "run".`,
    );
  }

  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: argv.slice(1),
      strict: true,
      allowPositionals: true,
      options: {
        suite: { type: "string" },
        url: { type: "string" },
        report: { type: "string" },
        timeout: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CliArgumentError(message);
  }

  if (parsed.values["help"] === true) {
    return { kind: "help" };
  }

  if (parsed.positionals.length > 0) {
    throw new CliArgumentError(
      `Unexpected positional argument(s): ${parsed.positionals.join(", ")}`,
    );
  }

  const suitePath = parsed.values["suite"];
  if (typeof suitePath !== "string" || suitePath.trim().length === 0) {
    throw new CliArgumentError(`Missing required option "--suite <path>"`);
  }

  const rawUrl = parsed.values["url"];
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    throw new CliArgumentError(`Missing required option "--url <url>"`);
  }

  let normalizedUrl: string;
  try {
    normalizedUrl = validateTargetUrl(rawUrl).toString();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CliArgumentError(message);
  }

  const rawReport = parsed.values["report"];
  let reportPath: string | undefined;
  if (rawReport !== undefined) {
    if (typeof rawReport !== "string" || rawReport.trim().length === 0) {
      throw new CliArgumentError(`Option "--report" requires a non-empty path`);
    }
    reportPath = rawReport;
  }

  const rawTimeout = parsed.values["timeout"];
  const timeoutMs =
    typeof rawTimeout === "string"
      ? parseTimeoutMs(rawTimeout, "--timeout")
      : DEFAULT_TIMEOUT_MS;

  return {
    kind: "run",
    suitePath,
    targetUrl: normalizedUrl,
    ...(reportPath !== undefined ? { reportPath } : {}),
    timeoutMs,
  };
}
