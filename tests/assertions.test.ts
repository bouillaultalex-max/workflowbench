import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CliArgumentError,
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  parseCliArgs,
} from "../src/cli/args.js";
import { evaluateAssertions } from "../src/engine/assertions.js";
import {
  jsonEquals,
  resolveJsonPointer,
  validateJsonPointer,
} from "../src/engine/json-pointer.js";
import { SuiteValidationError, validateSuite } from "../src/engine/suite.js";
import { sanitizeUrlForDisplay } from "../src/transport/http-client.js";

describe("JSON Pointer (RFC 6901)", () => {
  it("resolves root, nested objects, arrays, and escaped tokens", () => {
    const doc = {
      category: "shipping",
      nested: { items: ["alpha", "beta"] },
      "a/b": 1,
      "m~n": 2,
      "~1": "tilde-one",
      "/": "slash",
    };

    assert.deepEqual(resolveJsonPointer(doc, ""), {
      present: true,
      value: doc,
    });
    assert.deepEqual(resolveJsonPointer(doc, "/category"), {
      present: true,
      value: "shipping",
    });
    assert.deepEqual(resolveJsonPointer(doc, "/nested/items/1"), {
      present: true,
      value: "beta",
    });
    assert.deepEqual(resolveJsonPointer(doc, "/a~1b"), {
      present: true,
      value: 1,
    });
    assert.deepEqual(resolveJsonPointer(doc, "/m~0n"), {
      present: true,
      value: 2,
    });
    // Per RFC 6901, ~01 decodes to ~1 (not /).
    assert.deepEqual(resolveJsonPointer(doc, "/~01"), {
      present: true,
      value: "tilde-one",
    });
    assert.deepEqual(resolveJsonPointer(doc, "/~1"), {
      present: true,
      value: "slash",
    });
  });

  it("enforces RFC 6901 array index rules and ignores prototype properties", () => {
    const doc = { items: ["first", "second"] };

    assert.deepEqual(resolveJsonPointer(doc, "/items/0"), {
      present: true,
      value: "first",
    });
    assert.deepEqual(resolveJsonPointer(doc, "/items/01"), { present: false });
    assert.deepEqual(resolveJsonPointer(doc, "/items/-"), { present: false });
    assert.deepEqual(resolveJsonPointer(doc, "/items/2"), { present: false });
    assert.deepEqual(resolveJsonPointer(doc, "/toString"), { present: false });
    assert.deepEqual(resolveJsonPointer(doc, "/constructor"), {
      present: false,
    });
  });

  it("validates JSON Pointer syntax", () => {
    assert.equal(validateJsonPointer(""), null);
    assert.equal(validateJsonPointer("/category"), null);
    assert.equal(validateJsonPointer("/a~0b/c~1d"), null);

    assert.notEqual(validateJsonPointer("category"), null);
    assert.notEqual(validateJsonPointer("/bad~2escape"), null);
    assert.notEqual(validateJsonPointer("/trailing~"), null);
  });
});

describe("JSON structural equality", () => {
  it("ignores object key order and preserves array element order", () => {
    assert.equal(
      jsonEquals(
        { b: [1, { y: true, x: null }], a: "ok" },
        { a: "ok", b: [1, { x: null, y: true }] },
      ),
      true,
    );

    assert.equal(jsonEquals([1, 2], [2, 1]), false);
    assert.equal(jsonEquals([], {}), false);
    assert.equal(jsonEquals("1", 1), false);
    assert.equal(jsonEquals(null, false), false);
  });
});

describe("Assertion evaluation: null vs absent", () => {
  it("distinguishes an explicit null value from an absent property", () => {
    const response = {
      orderId: null,
      category: "shipping",
    };

    const results = evaluateAssertions(response, [
      { type: "equals", path: "/orderId", expected: null },
      { type: "absent", path: "/orderId" },
      { type: "equals", path: "/missingField", expected: null },
      { type: "absent", path: "/missingField" },
    ]);

    const [r0, r1, r2, r3] = results;
    assert.equal(r0?.type, "equals");
    assert.equal(r0.passed, true);
    assert.deepEqual(r0.actual, { present: true, value: null });

    assert.equal(r1?.type, "absent");
    assert.equal(r1.passed, false);
    assert.deepEqual(r1.actual, { present: true, value: null });

    assert.equal(r2?.type, "equals");
    assert.equal(r2.passed, false);
    assert.deepEqual(r2.actual, { present: false });

    assert.equal(r3?.type, "absent");
    assert.equal(r3.passed, true);
    assert.deepEqual(r3.actual, { present: false });
  });
});

describe("Suite validation", () => {
  it("rejects invalid version, duplicate ids, invalid pointers, and missing fields", () => {
    assert.throws(
      () =>
        validateSuite({
          version: 2,
          cases: [
            {
              id: "dup",
              input: { subject: "a" },
              assertions: [{ type: "equals", path: "no-leading-slash" }],
            },
            {
              id: "dup",
              assertions: [{ type: "unknown", path: "/x" }],
            },
          ],
        }),
      (error: unknown) => {
        assert.ok(error instanceof SuiteValidationError);
        const combined = error.issues.join("\n");
        assert.match(combined, /suite\.version/);
        assert.match(combined, /duplicate case id "dup"/);
        assert.match(combined, /cases\[0\]\.assertions\[0\]\.path/);
        assert.match(combined, /cases\[0\]\.assertions\[0\]\.expected/);
        assert.match(combined, /cases\[1\]\.input/);
        assert.match(combined, /cases\[1\]\.assertions\[0\]\.type/);
        return true;
      },
    );
  });
});

describe("URL sanitization and timeout bounds", () => {
  it("strips query parameters and fragments from displayed URLs and rejects embedded credentials", () => {
    assert.equal(
      sanitizeUrlForDisplay(
        "https://api.example.test:8443/v1/triage?api_key=secret&mode=fast#frag",
      ),
      "https://api.example.test:8443/v1/triage",
    );
    assert.equal(
      sanitizeUrlForDisplay("http://127.0.0.1:8787/baseline"),
      "http://127.0.0.1:8787/baseline",
    );
    assert.throws(
      () =>
        sanitizeUrlForDisplay(
          "https://user:pass@api.example.test/v1/triage?token=1#frag",
        ),
      /Target URL must not include embedded credentials/,
    );
  });

  it("accepts --timeout at inclusive boundaries 1 and 2147483647 and rejects out-of-range values", () => {
    const minParsed = parseCliArgs([
      "run",
      "--suite",
      "examples/smoke.json",
      "--url",
      "http://127.0.0.1:8787/baseline",
      "--timeout",
      String(MIN_TIMEOUT_MS),
    ]);
    assert.equal(minParsed.kind, "run");
    assert.equal(minParsed.timeoutMs, 1);

    const maxParsed = parseCliArgs([
      "run",
      "--suite",
      "examples/smoke.json",
      "--url",
      "http://127.0.0.1:8787/baseline",
      "--timeout",
      String(MAX_TIMEOUT_MS),
    ]);
    assert.equal(maxParsed.kind, "run");
    assert.equal(maxParsed.timeoutMs, 2_147_483_647);

    for (const invalid of ["0", "-1", "2147483648", "999999999999"]) {
      assert.throws(
        () =>
          parseCliArgs([
            "run",
            "--suite",
            "examples/smoke.json",
            "--url",
            "http://127.0.0.1:8787/baseline",
            `--timeout=${invalid}`,
          ]),
        CliArgumentError,
      );
    }
  });
});
