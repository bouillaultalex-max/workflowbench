import type { AssertionResult, CaseReport } from "../../../src/types.js";
import type { ComparedCase } from "../lib/compare.js";
import {
  alignCaseAssertions,
  formatDuration,
  formatExpectedValue,
  formatObservedValue,
  formatPathLabel,
} from "../lib/format.js";
import {
  AssertionBadge,
  CaseStatusBadge,
  DiffOutcomeBadge,
} from "./StatusBadge.js";

function AssertionObservedBlock({
  assertion,
}: {
  readonly assertion: AssertionResult;
}) {
  if (assertion.type === "schema") {
    if (assertion.passed) {
      return (
        <p className="observed-text">
          Matches JSON Schema (draft-07) — 0 violations
        </p>
      );
    }
    return (
      <div className="schema-violations">
        <p className="observed-text">
          {assertion.errors.length}{" "}
          {assertion.errors.length === 1 ? "violation" : "violations"}:
        </p>
        <ul className="violation-list">
          {assertion.errors.map((violation, index) => (
            <li key={`${violation.path}-${violation.keyword}-${index}`}>
              <code className="mono">{formatPathLabel(violation.path)}</code>{" "}
              <span className="violation-keyword">({violation.keyword})</span>:{" "}
              {violation.message}
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <pre
      className={`value-box ${
        !assertion.actual.present ? "value-box-absent" : ""
      }`}
    >
      {formatObservedValue(assertion.actual)}
    </pre>
  );
}

export function SingleCaseDetail({
  caseReport,
}: {
  readonly caseReport: CaseReport;
}) {
  return (
    <article className="detail-card" aria-labelledby="case-detail-heading">
      <header className="detail-header">
        <div>
          <h2 id="case-detail-heading" className="detail-title mono">
            {caseReport.id}
          </h2>
          <p className="detail-subtitle">
            Duration: {formatDuration(caseReport.durationMs)}
            {caseReport.httpStatus !== undefined
              ? ` · HTTP ${caseReport.httpStatus}`
              : ""}
          </p>
        </div>
        <CaseStatusBadge status={caseReport.status} />
      </header>

      {caseReport.error !== undefined && (
        <div role="alert" className="alert-error">
          <strong>Error ({caseReport.error.kind}):</strong>{" "}
          {caseReport.error.message}
        </div>
      )}

      <section aria-label="Assertions" className="assertions-section">
        <h3 className="section-heading">
          Assertions ({caseReport.assertions.length})
        </h3>

        {caseReport.assertions.length === 0 ? (
          <p className="muted-note">
            No assertions were evaluated for this case.
          </p>
        ) : (
          <ul className="assertion-list">
            {caseReport.assertions.map((assertion, index) => (
              <li
                key={`${assertion.type}-${assertion.path}-${index}`}
                className={`assertion-card ${
                  assertion.passed ? "assertion-pass" : "assertion-fail"
                }`}
              >
                <div className="assertion-card-header">
                  <div className="assertion-meta">
                    <span className="assertion-type-tag">{assertion.type}</span>
                    <code className="mono assertion-path">
                      {formatPathLabel(assertion.path)}
                    </code>
                  </div>
                  <AssertionBadge passed={assertion.passed} />
                </div>

                <div className="expected-observed-grid">
                  <div className="value-column">
                    <div className="value-label">Expected</div>
                    <pre className="value-box">
                      {formatExpectedValue(assertion)}
                    </pre>
                  </div>
                  <div className="value-column">
                    <div className="value-label">Observed</div>
                    <AssertionObservedBlock assertion={assertion} />
                  </div>
                </div>

                <p className="assertion-message">{assertion.message}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </article>
  );
}

function CaseSideSummary({
  label,
  caseReport,
}: {
  readonly label: string;
  readonly caseReport?: CaseReport;
}) {
  if (caseReport === undefined) {
    return (
      <div className="side-summary side-summary-missing">
        <div className="side-summary-label">{label}</div>
        <p className="muted-note">Not present in this report.</p>
      </div>
    );
  }

  return (
    <div className="side-summary">
      <div className="side-summary-top">
        <span className="side-summary-label">{label}</span>
        <CaseStatusBadge status={caseReport.status} />
      </div>
      <p className="side-summary-meta">
        Duration: {formatDuration(caseReport.durationMs)}
        {caseReport.httpStatus !== undefined
          ? ` · HTTP ${caseReport.httpStatus}`
          : ""}
      </p>
      {caseReport.error !== undefined && (
        <div role="alert" className="alert-error alert-compact">
          <strong>{caseReport.error.kind}:</strong> {caseReport.error.message}
        </div>
      )}
    </div>
  );
}

export function ComparedCaseDetail({
  comparedCase,
}: {
  readonly comparedCase: ComparedCase;
}) {
  const alignedAssertions = alignCaseAssertions(
    comparedCase.baseline,
    comparedCase.candidate,
  );

  return (
    <article className="detail-card" aria-labelledby="compare-detail-heading">
      <header className="detail-header">
        <div>
          <h2 id="compare-detail-heading" className="detail-title mono">
            {comparedCase.id}
          </h2>
          <p className="detail-subtitle">
            {comparedCase.outcome === "regression"
              ? "Passed in baseline, failed or errored in candidate."
              : comparedCase.outcome === "fix"
                ? "Failed or errored in baseline, now passes in candidate."
                : comparedCase.outcome === "added"
                  ? "Case present only in the candidate report."
                  : comparedCase.outcome === "removed"
                    ? "Case present only in the baseline report."
                    : "Pass/fail outcome unchanged between baseline and candidate."}
          </p>
        </div>
        <DiffOutcomeBadge outcome={comparedCase.outcome} />
      </header>

      <div className="side-by-side-grid" aria-label="Run status comparison">
        <CaseSideSummary label="Baseline" caseReport={comparedCase.baseline} />
        <CaseSideSummary
          label="Candidate"
          caseReport={comparedCase.candidate}
        />
      </div>

      <section aria-label="Assertion comparison" className="assertions-section">
        <h3 className="section-heading">
          Assertion comparison ({alignedAssertions.length})
        </h3>

        {alignedAssertions.length === 0 ? (
          <p className="muted-note">
            No assertions were evaluated for this case in either report.
          </p>
        ) : (
          <ul className="assertion-list">
            {alignedAssertions.map((item) => {
              const referenceAssertion = item.candidate ?? item.baseline;
              return (
                <li
                  key={item.key}
                  data-assertion-path={item.path}
                  data-assertion-type={item.type}
                  className={`assertion-card ${
                    item.changed ? "assertion-changed" : "assertion-unchanged"
                  }`}
                >
                  <div className="assertion-card-header">
                    <div className="assertion-meta">
                      <span className="assertion-type-tag">{item.type}</span>
                      <code className="mono assertion-path">
                        {formatPathLabel(item.path)}
                      </code>
                      {item.expectationChanged && (
                        <span className="changed-tag">Expectation changed</span>
                      )}
                      {item.changed && !item.expectationChanged && (
                        <span className="changed-tag">Changed</span>
                      )}
                    </div>
                    {!item.expectationChanged &&
                      referenceAssertion !== undefined && (
                        <span className="expected-inline">
                          Expected:{" "}
                          <code className="mono">
                            {formatExpectedValue(referenceAssertion)}
                          </code>
                        </span>
                      )}
                  </div>

                  <div className="side-by-side-grid">
                    <div
                      className="value-column compare-column"
                      data-side="baseline"
                    >
                      <div className="compare-column-header">
                        <span className="value-label">
                          {item.expectationChanged
                            ? "Baseline"
                            : "Baseline observed"}
                        </span>
                        {item.baseline !== undefined ? (
                          <AssertionBadge passed={item.baseline.passed} />
                        ) : (
                          <span className="muted-tag">Not present</span>
                        )}
                      </div>
                      {item.baseline !== undefined ? (
                        <>
                          {item.expectationChanged && (
                            <div className="side-expected-block">
                              <div className="value-label">Expected</div>
                              <pre className="value-box">
                                {formatExpectedValue(item.baseline)}
                              </pre>
                              <div className="value-label">Observed</div>
                            </div>
                          )}
                          <AssertionObservedBlock assertion={item.baseline} />
                          <p className="assertion-message">
                            {item.baseline.message}
                          </p>
                        </>
                      ) : (
                        <p className="muted-note">
                          Assertion absent from baseline report.
                        </p>
                      )}
                    </div>

                    <div
                      className="value-column compare-column"
                      data-side="candidate"
                    >
                      <div className="compare-column-header">
                        <span className="value-label">
                          {item.expectationChanged
                            ? "Candidate"
                            : "Candidate observed"}
                        </span>
                        {item.candidate !== undefined ? (
                          <AssertionBadge passed={item.candidate.passed} />
                        ) : (
                          <span className="muted-tag">Not present</span>
                        )}
                      </div>
                      {item.candidate !== undefined ? (
                        <>
                          {item.expectationChanged && (
                            <div className="side-expected-block">
                              <div className="value-label">Expected</div>
                              <pre className="value-box">
                                {formatExpectedValue(item.candidate)}
                              </pre>
                              <div className="value-label">Observed</div>
                            </div>
                          )}
                          <AssertionObservedBlock assertion={item.candidate} />
                          <p className="assertion-message">
                            {item.candidate.message}
                          </p>
                        </>
                      ) : (
                        <p className="muted-note">
                          Assertion absent from candidate report.
                        </p>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </article>
  );
}
