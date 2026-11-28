#!/usr/bin/env node

import { realpathSync } from "node:fs";
import { mkdir, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CliArgumentError,
  getUsageText,
  parseCliArgs,
} from "./cli/args.js";
import { formatReportSummary } from "./cli/format.js";
import { runSuite } from "./engine/runner.js";
import { loadSuiteFromFile, SuiteValidationError } from "./engine/suite.js";
import type { BenchmarkReport } from "./types.js";

export interface CliIO {
  readonly stdout: (message: string) => void;
  readonly stderr: (message: string) => void;
}

const DEFAULT_IO: CliIO = {
  stdout: (message: string) => {
    process.stdout.write(`${message}\n`);
  },
  stderr: (message: string) => {
    process.stderr.write(`${message}\n`);
  },
};

class ReportPathConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportPathConflictError";
  }
}

async function assertReportDoesNotOverwriteSuite(
  suitePath: string,
  reportPath: string,
): Promise<void> {
  const resolvedSuite = resolve(suitePath);
  const resolvedReport = resolve(reportPath);

  if (resolvedSuite === resolvedReport) {
    throw new ReportPathConflictError(
      `Report path ${JSON.stringify(reportPath)} must not overwrite suite file ${JSON.stringify(suitePath)}`,
    );
  }

  let suiteStat;
  let suiteReal: string;
  try {
    [suiteStat, suiteReal] = await Promise.all([
      stat(resolvedSuite, { bigint: true }),
      realpath(resolvedSuite),
    ]);
  } catch {
    // If the suite path cannot be read/stat'd, loadSuiteFromFile will report the error before any request.
    return;
  }

  let reportStat;
  try {
    reportStat = await stat(resolvedReport, { bigint: true });
  } catch {
    // Report file does not exist yet; check whether its resolved parent directory + basename matches the suite's real path.
    try {
      const reportParentReal = await realpath(dirname(resolvedReport));
      const reportCanonical = join(reportParentReal, basename(resolvedReport));
      if (reportCanonical === suiteReal) {
        throw new ReportPathConflictError(
          `Report path ${JSON.stringify(reportPath)} resolves to suite file ${JSON.stringify(suitePath)}; refusing to overwrite the suite`,
        );
      }
    } catch (error) {
      if (error instanceof ReportPathConflictError) {
        throw error;
      }
    }
    return;
  }

  if (reportStat.dev === suiteStat.dev && reportStat.ino === suiteStat.ino) {
    throw new ReportPathConflictError(
      `Report path ${JSON.stringify(reportPath)} points to the same file as suite ${JSON.stringify(suitePath)}; refusing to overwrite the suite`,
    );
  }

  try {
    const reportReal = await realpath(resolvedReport);
    if (reportReal === suiteReal) {
      throw new ReportPathConflictError(
        `Report path ${JSON.stringify(reportPath)} resolves to suite file ${JSON.stringify(suitePath)}; refusing to overwrite the suite`,
      );
    }
  } catch (error) {
    if (error instanceof ReportPathConflictError) {
      throw error;
    }
  }
}

async function writeReportFile(
  reportPath: string,
  report: BenchmarkReport,
): Promise<void> {
  const resolvedPath = resolve(reportPath);
  const parentDir = dirname(resolvedPath);
  await mkdir(parentDir, { recursive: true });
  await writeFile(resolvedPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

export async function runCli(
  argv: readonly string[],
  io: CliIO = DEFAULT_IO,
): Promise<number> {
  let command;
  try {
    command = parseCliArgs(argv);
  } catch (error) {
    if (error instanceof CliArgumentError) {
      io.stderr(`Error: ${error.message}\n\n${getUsageText()}`);
      return 2;
    }
    throw error;
  }

  if (command.kind === "help") {
    io.stdout(getUsageText());
    return 0;
  }

  if (command.reportPath !== undefined) {
    try {
      await assertReportDoesNotOverwriteSuite(
        command.suitePath,
        command.reportPath,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      io.stderr(`Error: ${message}`);
      return 2;
    }
  }

  let suite;
  try {
    suite = await loadSuiteFromFile(command.suitePath);
  } catch (error) {
    if (error instanceof SuiteValidationError) {
      io.stderr(`Error: ${error.message}`);
      return 2;
    }
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`Error: ${message}`);
    return 2;
  }

  const report = await runSuite({
    suite,
    suitePath: command.suitePath,
    targetUrl: command.targetUrl,
    timeoutMs: command.timeoutMs,
  });

  if (command.reportPath !== undefined) {
    try {
      await writeReportFile(command.reportPath, report);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      io.stderr(
        `Error: Failed to write report to ${JSON.stringify(command.reportPath)}: ${message}`,
      );
      return 2;
    }
  }

  io.stdout(formatReportSummary(report, command.reportPath));

  if (report.summary.failed > 0 || report.summary.error > 0) {
    return 1;
  }

  return 0;
}

function isDirectExecution(): boolean {
  const invokedPath = process.argv[1];
  if (invokedPath === undefined) {
    return false;
  }

  try {
    return realpathSync(invokedPath) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  runCli(process.argv.slice(2))
    .then((exitCode) => {
      process.exitCode = exitCode;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`Fatal error: ${message}\n`);
      process.exitCode = 2;
    });
}
