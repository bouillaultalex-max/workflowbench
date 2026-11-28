# WorkflowBench

WorkflowBench is an open-source local tool for testing the JSON contract of HTTP AI workflows and spotting regressions between two runs. It is built for developers modifying a prompt, model, or workflow branch who want to inspect concrete behavior changes before merging.

> **Demo notice:** The bundled email triage demo runs completely locally with deterministic simulated outputs for two workflow versions (`/baseline` and `/candidate`). It requires no API keys, external accounts, or real personal data.

## Quick Start (Clean Clone)

Requires **Node.js 24 LTS** (`node -v` >= `24.0.0`) and **npm**.

```bash
npm ci
npm run check
npm run demo
```

Then inspect the two generated reports locally in the React UI:

```bash
npm run ui:preview
```

Open the local URL printed by Vite (`http://127.0.0.1:4173` by default), click **Load example comparison (20 cases)**, and select the `no-order-reference` regression to inspect `Field absent` (baseline, `PASS`) side by side with `"ORD-0000"` (candidate, `FAIL`).

![WorkflowBench comparison showing the no-order-reference regression and the unexpected ORD-0000 value](docs/assets/workflowbench-comparison.png)

## Example Output

Running `npm run demo` starts the local loopback demo server, runs the compiled CLI against both `/baseline` and `/candidate` using the 20-case suite (`examples/email-triage.json`), writes `artifacts/baseline.json` and `artifacts/candidate.json`, and verifies the expected exit codes (`1` and `1`) and diff:

```text
=== Running baseline workflow ===
WorkflowBench run
Suite: examples/email-triage.json (20 cases)
Target: http://127.0.0.1:8787/baseline

[PASS] shipping-with-order-id (31.9 ms)
[PASS] no-order-reference (2.5 ms)
[FAIL] billing-refund-duplicate-charge (2.8 ms)
  - equals /category: expected "billing", observed "shipping"
[FAIL] billing-invoice-for-delivered-shipment (2.6 ms)
  - equals /category: expected "billing", observed "shipping"
...
Summary: 18 passed, 2 failed, 0 errors (20 total, 85 ms)
Report: artifacts/baseline.json

=== Running candidate workflow ===
WorkflowBench run
Suite: examples/email-triage.json (20 cases)
Target: http://127.0.0.1:8787/candidate

[PASS] shipping-with-order-id (29.4 ms)
[FAIL] no-order-reference (2.3 ms)
  - absent /orderId: expected <absent>, observed "ORD-0000"
[PASS] billing-refund-duplicate-charge (2.5 ms)
[PASS] billing-invoice-for-delivered-shipment (2.5 ms)
...
Summary: 19 passed, 1 failed, 0 errors (20 total, 74.1 ms)
Report: artifacts/candidate.json

Demo verification passed:
  - Baseline:  exit 1 (18 passed, 2 failed) -> artifacts/baseline.json
  - Candidate: exit 1 (19 passed, 1 failed) -> artifacts/candidate.json
  - Diff:      2 fixes (billing-refund-duplicate-charge, billing-invoice-for-delivered-shipment), 1 regression (no-order-reference)
```

## Commands Reference

| Command | Description |
| --- | --- |
| `npm ci` | Clean install from `package-lock.json` |
| `npm run check` | Strict TypeScript typecheck (core + web), production build (`dist/` + `dist-web/`), and all automated tests |
| `npm run typecheck` | Run `tsc --noEmit` on both core/tests (`tsconfig.json`) and React UI (`tsconfig.web.json`) |
| `npm run build` | Compile CLI/engine/demo to `dist/` and build React UI bundle to `dist-web/` |
| `npm test` | Build core + tests and execute the `node --test` suite |
| `npm run demo` | Run the automated two-version 20-case demo and verify exit codes and reports |
| `npm run demo:server` | Run the standalone loopback demo server on `http://127.0.0.1:8787` (`/baseline`, `/candidate`, `/health`) |
| `npm run ui:dev` | Start the Vite dev server for the local React report viewer (`127.0.0.1:5173`) |
| `npm run ui:preview` | Serve the production React build (`dist-web/`) locally (`127.0.0.1:4173`) |

### Running the CLI Manually

Start the loopback demo server in one terminal:

```bash
npm run build:core
npm run demo:server
```

Run the CLI in a second terminal against either the 20-case suite or the 3-case smoke suite:

```bash
# 20-case full email triage comparison
node dist/cli.js run \
  --suite examples/email-triage.json \
  --url http://127.0.0.1:8787/baseline \
  --report artifacts/baseline.json

node dist/cli.js run \
  --suite examples/email-triage.json \
  --url http://127.0.0.1:8787/candidate \
  --report artifacts/candidate.json

# 3-case quick smoke suite (2 passed, 1 failed)
node dist/cli.js run \
  --suite examples/smoke.json \
  --url http://127.0.0.1:8787/baseline \
  --report artifacts/baseline.json
```

## CLI Options and Exit Codes

```bash
node dist/cli.js run --suite <path> --url <http(s)-url> [--report <path>] [--timeout <ms>]
```

- `--suite <path>`: Path to a version 1 JSON suite file (required). Validated completely before any HTTP request is issued.
- `--url <url>`: Target workflow endpoint (`http:` or `https:`, required). URLs containing embedded credentials (`username` or `password`) are rejected with exit code `2` before any request is sent. Each case sends `input` as the JSON body of a `POST` request to the original URL. Query parameters and fragments are stripped from terminal output and JSON reports. Redirects (`3xx`) are treated as case errors, are not followed, and do not expose the `Location` target in diagnostics.
- `--report <path>`: Optional output path for the versioned JSON report. Written even when the run exits with code `1`. Refuses to overwrite the `--suite` file (including via symlinks or hard links) with exit code `2` before any request is sent.
- `--timeout <ms>`: Per-case timeout in milliseconds (`1` to `2147483647` inclusive, default: `10000`), covering both response headers and reading the full response body.

### Exit Codes

| Code | Meaning |
| --- | --- |
| `0` | All cases passed. |
| `1` | Run completed with at least one `failed` or `error` case (requested `--report` is still written). |
| `2` | Invalid CLI usage/options, URL with embedded credentials, invalid suite or schema, `--report` targeting the `--suite` file (all checked before any HTTP request), or report write failure. |

## Input Specification (Suite v1)

A suite is a single JSON file with `version: 1` and a non-empty `cases` array. Each case has a unique stable `id`, a JSON `input` sent verbatim as the `POST` body, and a non-empty `assertions` list:

```json
{
  "version": 1,
  "cases": [
    {
      "id": "no-order-reference",
      "input": {
        "from": "buyer-02@example.test",
        "subject": "Where is my parcel?",
        "body": "Can you help me track my parcel?"
      },
      "assertions": [
        {
          "type": "schema",
          "schema": {
            "$schema": "http://json-schema.org/draft-07/schema#",
            "type": "object",
            "additionalProperties": false,
            "required": ["category", "priority", "needsHumanReview"],
            "properties": {
              "category": { "$ref": "#/definitions/category" },
              "priority": { "type": "string", "enum": ["low", "normal", "high"] },
              "orderId": { "type": "string", "pattern": "^ORD-[0-9]{4,}$" },
              "needsHumanReview": { "type": "boolean" }
            },
            "definitions": {
              "category": {
                "type": "string",
                "enum": ["shipping", "billing", "account", "general"]
              }
            }
          }
        },
        { "type": "equals", "path": "/category", "expected": "shipping" },
        { "type": "absent", "path": "/orderId" }
      ]
    }
  ]
}
```

### Assertions and Semantics

- **JSON Pointers (RFC 6901)**: Paths follow RFC 6901 (`""` targets the root JSON document; `~1` decodes `/` and `~0` decodes `~`).
- **`null` vs absent**: A present property whose value is `null` is strictly distinct from an absent property (`{ "present": true, "value": null }` vs `{ "present": false }` in JSON reports, rendered as `null` vs `Field absent` in the UI).
- **`equals`** (`{ "type": "equals", "path": "...", "expected": <json> }`): Structural JSON equality — object key order is ignored, array element order is preserved, no type coercion.
- **`absent`** (`{ "type": "absent", "path": "..." }`): Passes only when the JSON Pointer does not resolve to any value.
- **`schema`** (`{ "type": "schema", "schema": { ... } }`): Validates the entire JSON response against **JSON Schema draft-07** via Ajv.
  - **Pre-validation**: Every schema is validated and compiled before any HTTP request is sent. Invalid draft-07 schemas, unsupported `$schema` dialects, asynchronous Ajv schemas (`"$async"`), or unresolvable references exit with code `2`.
  - **Local references (`$ref`)**: Local JSON Pointer references within the same schema (`"#"` and `"#/..."`, e.g. `"#/definitions/..."`) are supported. External references (`http://`, `https://`, `file://`, relative file paths, cross-schema IDs) and non-pointer anchors (`"#anchor"`) are rejected during suite validation. Runtime evaluation errors (such as unguarded circular `$ref` cycles) record the case as `error` (`schema_evaluation`), continue executing remaining cases, and still write the report.
  - **`format` keyword**: In v1, the JSON Schema `format` keyword is treated as an annotation and **ignored during validation**.
  - **No coercion or mutation**: Type coercion, default injection, and additional-property stripping are disabled (`coerceTypes: false`, `useDefaults: false`, `removeAdditional: false`).

### Case Statuses

- `passed`: All assertions on the case passed.
- `failed`: Valid HTTP `2xx` JSON response received, but at least one assertion failed.
- `error`: Transport/protocol/evaluation failure (`network`, `timeout`, `redirect`, `http_status`, `invalid_json`, `schema_evaluation`). Remaining cases still run in order.

## Local React Report Inspector

The bundled React + Vite web UI (`web/`) runs 100% locally in the browser with no uploads and no telemetry:

- **Single Report Mode**: Open any local v1 JSON report, filter by status (`passed`, `failed`, `error`), search by case ID / path / value / error, and inspect expected vs observed values and schema violations.
- **Two-Report Comparison Mode**: Match cases by stable `id` across Baseline and Candidate reports:
  - `passed` -> `failed` or `error` = **Regression** (`↓ REGRESSION`)
  - `failed` or `error` -> `passed` = **Fix** (`↑ FIXED`)
  - Candidate-only = **Added** (`+ ADDED`), Baseline-only = **Removed** (`− REMOVED`)
  - Otherwise = **Unchanged** (`= UNCHANGED`)
  - When an `equals` assertion changes its expected value between reports, each report displays its own expected value in its column with an explicit **Expectation changed** tag (even when statuses and observed values are identical).
- **Bundled Demo Reports**: Includes CLI-generated reports at `web/public/examples/baseline.json` and `web/public/examples/candidate.json` for immediate exploration.
- **Accessibility & Validation**: Keyboard navigation (`Tab`, `ArrowUp`/`ArrowDown`, `Home`/`End`), visible focus indicators, non-color-dependent badges, responsive desktop/mobile layout, and explicit diagnostics for empty files, invalid JSON, or unsupported report versions.

## Failing Your Own CI with the Real CLI Exit Code

`npm run demo` validates the intentionally buggy demo endpoints (expecting exit code `1` from each run and exiting `0` when the expected scenario matches). In your own CI pipeline, run the CLI directly so regressions fail the job with the real exit code (`1` or `2`):

```yaml
name: Workflow contract tests

on:
  pull_request:

jobs:
  workflow-contracts:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: "24"
          cache: npm

      - run: npm ci
      - run: npm run build:core

      - name: Start your workflow service
        run: ./scripts/start-workflow.sh

      - name: Run WorkflowBench contract suite
        run: |
          node dist/cli.js run \
            --suite tests/workflow-suite.json \
            --url http://127.0.0.1:8787/workflow \
            --report artifacts/workflow-report.json

      - name: Upload report even on failure
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: workflowbench-report
          path: artifacts/workflow-report.json
```

This repository's own CI workflow is defined in [`.github/workflows/ci.yml`](.github/workflows/ci.yml) using Node.js 24 with `npm ci`, `npm run check`, and `npm run demo`.

## Report Contents and Privacy

Generated JSON reports (`version: 1`) contain:

- Run metadata (`generatedAt`, `suite.path`, `suite.version`, sanitized `target.url` without query parameters or fragments)
- Aggregate counts and total duration (`summary`)
- Per-case `id`, `status`, `durationMs`, optional `httpStatus`, `assertions` (paths, expected values, observed values at asserted paths with explicit `{ "present": false }` when absent, schema violations), and short `error` diagnostics

Because asserted expected and observed values are stored in reports for diagnosis, use fictional test fixtures rather than real personal data or secrets when sharing suites or reports.

## v1 Scope and Non-Goals

**Included in v1:**

- Deterministic HTTP/HTTPS JSON contract runner and CLI (`equals`, `absent`, JSON Schema draft-07 `schema`)
- Versioned JSON reports and local two-report regression comparison
- Offline deterministic 20-case email triage demo (`/baseline` vs `/candidate`)
- Local browser-only React + Vite report viewer and comparator
- Node.js 24 GitHub Actions CI verification

**Out of scope for v1:**

- User accounts, hosted cloud services, or databases
- Vendor-specific LLM or workflow provider integrations
- Arbitrary user code execution inside suites
- LLM-as-a-judge evaluation
- Secret management or credential storage

## License

Released under the **MIT License**. See [LICENSE](LICENSE) for details.
