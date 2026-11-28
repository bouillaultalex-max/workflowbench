import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type { CaseStatus } from "../../src/types.js";
import {
  ComparedCaseDetail,
  SingleCaseDetail,
} from "./components/CaseDetail.js";
import {
  ReportLoader,
  type LoadedReportSlot,
} from "./components/ReportLoader.js";
import {
  CaseStatusBadge,
  DiffOutcomeBadge,
} from "./components/StatusBadge.js";
import {
  compareReports,
  filterComparedCases,
  filterSingleCases,
  type ComparisonOutcome,
} from "./lib/compare.js";
import { formatDuration } from "./lib/format.js";
import { parseReportJson } from "./lib/report-parser.js";

type ViewMode = "compare" | "single";

const SINGLE_FILTERS: ReadonlyArray<{
  readonly value: "all" | CaseStatus;
  readonly label: string;
}> = [
  { value: "all", label: "All" },
  { value: "failed", label: "Failed" },
  { value: "error", label: "Error" },
  { value: "passed", label: "Passed" },
];

const COMPARE_FILTERS: ReadonlyArray<{
  readonly value: "all" | ComparisonOutcome;
  readonly label: string;
}> = [
  { value: "all", label: "All" },
  { value: "regression", label: "Regressions" },
  { value: "fix", label: "Fixes" },
  { value: "added", label: "Added" },
  { value: "removed", label: "Removed" },
  { value: "unchanged", label: "Unchanged" },
];

async function readTextFromFile(file: File): Promise<string> {
  return file.text();
}

export function App() {
  const [mode, setMode] = useState<ViewMode>("compare");

  const [singleSlot, setSingleSlot] = useState<LoadedReportSlot | null>(null);
  const [baselineSlot, setBaselineSlot] = useState<LoadedReportSlot | null>(
    null,
  );
  const [candidateSlot, setCandidateSlot] = useState<LoadedReportSlot | null>(
    null,
  );

  const [singleError, setSingleError] = useState<string | null>(null);
  const [baselineError, setBaselineError] = useState<string | null>(null);
  const [candidateError, setCandidateError] = useState<string | null>(null);
  const [loadingExample, setLoadingExample] = useState(false);

  const [singleStatusFilter, setSingleStatusFilter] = useState<
    "all" | CaseStatus
  >("all");
  const [compareOutcomeFilter, setCompareOutcomeFilter] = useState<
    "all" | ComparisonOutcome
  >("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);

  const caseButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const comparison = useMemo(() => {
    if (baselineSlot === null || candidateSlot === null) {
      return null;
    }
    return compareReports(baselineSlot.report, candidateSlot.report);
  }, [baselineSlot, candidateSlot]);

  const filteredSingleCases = useMemo(() => {
    if (singleSlot === null) {
      return [];
    }
    return filterSingleCases(
      singleSlot.report.cases,
      singleStatusFilter,
      searchQuery,
    );
  }, [singleSlot, singleStatusFilter, searchQuery]);

  const filteredComparedCases = useMemo(() => {
    if (comparison === null) {
      return [];
    }
    return filterComparedCases(
      comparison.cases,
      compareOutcomeFilter,
      searchQuery,
    );
  }, [comparison, compareOutcomeFilter, searchQuery]);

  const visibleCaseIds = useMemo(() => {
    if (mode === "single") {
      return filteredSingleCases.map((item) => item.id);
    }
    return filteredComparedCases.map((item) => item.id);
  }, [mode, filteredSingleCases, filteredComparedCases]);

  useEffect(() => {
    if (visibleCaseIds.length === 0) {
      setSelectedCaseId(null);
      return;
    }
    if (selectedCaseId === null || !visibleCaseIds.includes(selectedCaseId)) {
      if (mode === "compare" && comparison !== null) {
        const firstRegression = filteredComparedCases.find(
          (item) => item.outcome === "regression",
        );
        setSelectedCaseId(firstRegression?.id ?? visibleCaseIds[0] ?? null);
      } else {
        setSelectedCaseId(visibleCaseIds[0] ?? null);
      }
    }
  }, [
    visibleCaseIds,
    selectedCaseId,
    mode,
    comparison,
    filteredComparedCases,
  ]);

  const selectedSingleCase = useMemo(() => {
    if (mode !== "single" || selectedCaseId === null) {
      return null;
    }
    return (
      filteredSingleCases.find((item) => item.id === selectedCaseId) ?? null
    );
  }, [mode, filteredSingleCases, selectedCaseId]);

  const selectedComparedCase = useMemo(() => {
    if (mode !== "compare" || selectedCaseId === null) {
      return null;
    }
    return (
      filteredComparedCases.find((item) => item.id === selectedCaseId) ?? null
    );
  }, [mode, filteredComparedCases, selectedCaseId]);

  async function loadFileIntoSlot(
    file: File,
    setSlot: (slot: LoadedReportSlot | null) => void,
    setError: (error: string | null) => void,
  ): Promise<void> {
    try {
      const content = await readTextFromFile(file);
      const parsed = parseReportJson(content);
      if (!parsed.ok) {
        setSlot(null);
        setError(parsed.message);
        return;
      }
      setError(null);
      setSlot({ fileName: file.name, report: parsed.report });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setSlot(null);
      setError(`Unable to read file: ${message}`);
    }
  }

  async function fetchExampleReport(
    url: string,
    fileName: string,
  ): Promise<{ slot: LoadedReportSlot | null; error: string | null }> {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        return {
          slot: null,
          error: `HTTP ${response.status} while loading ${fileName}.`,
        };
      }
      const text = await response.text();
      const parsed = parseReportJson(text);
      if (!parsed.ok) {
        return { slot: null, error: parsed.message };
      }
      return { slot: { fileName, report: parsed.report }, error: null };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { slot: null, error: `Failed to fetch example report: ${message}` };
    }
  }

  async function handleLoadExampleComparison(): Promise<void> {
    setLoadingExample(true);
    setCompareOutcomeFilter("all");
    setSearchQuery("");
    try {
      const [baseResult, candResult] = await Promise.all([
        fetchExampleReport("./examples/baseline.json", "examples/baseline.json"),
        fetchExampleReport(
          "./examples/candidate.json",
          "examples/candidate.json",
        ),
      ]);
      setBaselineSlot(baseResult.slot);
      setBaselineError(baseResult.error);
      setCandidateSlot(candResult.slot);
      setCandidateError(candResult.error);
    } finally {
      setLoadingExample(false);
    }
  }

  async function handleLoadExampleSingle(): Promise<void> {
    setLoadingExample(true);
    setSingleStatusFilter("all");
    setSearchQuery("");
    try {
      const result = await fetchExampleReport(
        "./examples/baseline.json",
        "examples/baseline.json",
      );
      setSingleSlot(result.slot);
      setSingleError(result.error);
    } finally {
      setLoadingExample(false);
    }
  }

  function handleClearAll(): void {
    setSearchQuery("");
    setSelectedCaseId(null);
    if (mode === "single") {
      setSingleSlot(null);
      setSingleError(null);
      setSingleStatusFilter("all");
    } else {
      setBaselineSlot(null);
      setCandidateSlot(null);
      setBaselineError(null);
      setCandidateError(null);
      setCompareOutcomeFilter("all");
    }
  }

  function handleListKeyDown(
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ): void {
    const lastIndex = visibleCaseIds.length - 1;
    if (lastIndex < 0) {
      return;
    }

    let nextIndex: number | null = null;
    if (event.key === "ArrowDown") {
      nextIndex = Math.min(lastIndex, index + 1);
    } else if (event.key === "ArrowUp") {
      nextIndex = Math.max(0, index - 1);
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = lastIndex;
    }

    if (nextIndex !== null) {
      event.preventDefault();
      const nextId = visibleCaseIds[nextIndex];
      if (nextId !== undefined) {
        setSelectedCaseId(nextId);
        caseButtonRefs.current[nextIndex]?.focus();
      }
    }
  }

  const singleCounts = singleSlot
    ? {
        all: singleSlot.report.summary.total,
        passed: singleSlot.report.summary.passed,
        failed: singleSlot.report.summary.failed,
        error: singleSlot.report.summary.error,
      }
    : null;

  const compareCounts = comparison
    ? {
        all: comparison.summary.total,
        regression: comparison.summary.regression,
        fix: comparison.summary.fix,
        added: comparison.summary.added,
        removed: comparison.summary.removed,
        unchanged: comparison.summary.unchanged,
      }
    : null;

  const hasActiveData =
    mode === "single" ? singleSlot !== null : comparison !== null;

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <header className="app-header">
        <div className="app-header-inner">
          <div>
            <h1 className="app-title">WorkflowBench</h1>
            <p className="app-tagline">
              Local JSON contract report viewer and regression comparator
            </p>
          </div>
          <nav className="mode-switch" aria-label="View mode">
            <button
              type="button"
              className={`mode-tab ${mode === "compare" ? "mode-tab-active" : ""}`}
              aria-pressed={mode === "compare"}
              onClick={() => {
                setMode("compare");
                setSelectedCaseId(null);
              }}
            >
              Compare two reports
            </button>
            <button
              type="button"
              className={`mode-tab ${mode === "single" ? "mode-tab-active" : ""}`}
              aria-pressed={mode === "single"}
              onClick={() => {
                setMode("single");
                setSelectedCaseId(null);
              }}
            >
              Inspect single report
            </button>
          </nav>
        </div>
      </header>

      <main id="main-content" className="app-main">
        <ReportLoader
          mode={mode}
          singleSlot={singleSlot}
          baselineSlot={baselineSlot}
          candidateSlot={candidateSlot}
          singleError={singleError}
          baselineError={baselineError}
          candidateError={candidateError}
          loadingExample={loadingExample}
          onSelectSingleFile={(file) =>
            void loadFileIntoSlot(file, setSingleSlot, setSingleError)
          }
          onSelectBaselineFile={(file) =>
            void loadFileIntoSlot(file, setBaselineSlot, setBaselineError)
          }
          onSelectCandidateFile={(file) =>
            void loadFileIntoSlot(file, setCandidateSlot, setCandidateError)
          }
          onLoadExampleComparison={() => void handleLoadExampleComparison()}
          onLoadExampleSingle={() => void handleLoadExampleSingle()}
          onClearAll={handleClearAll}
        />

        {!hasActiveData ? (
          <section className="panel empty-state" aria-label="Empty state">
            {mode === "compare" ? (
              <>
                <h2 className="empty-state-title">
                  {baselineSlot !== null || candidateSlot !== null
                    ? "Load the second report to compare runs"
                    : "No comparison loaded yet"}
                </h2>
                <p className="empty-state-body">
                  {baselineSlot !== null && candidateSlot === null
                    ? "Baseline report is loaded. Select a candidate JSON report to detect regressions, fixes, and added or removed cases."
                    : baselineSlot === null && candidateSlot !== null
                      ? "Candidate report is loaded. Select a baseline JSON report to compare against it."
                      : "Open two local WorkflowBench v1 JSON reports above, or load the bundled 20-case email triage demo generated by the CLI."}
                </p>
              </>
            ) : (
              <>
                <h2 className="empty-state-title">No report loaded yet</h2>
                <p className="empty-state-body">
                  Select a local WorkflowBench v1 JSON report above, or load the
                  bundled example report to inspect case statuses, expected vs.
                  observed values, and schema diagnostics.
                </p>
              </>
            )}
          </section>
        ) : (
          <>
            <section className="panel controls-panel" aria-label="Filters">
              <div className="filter-row">
                <div
                  className="filter-chips"
                  role="group"
                  aria-label={
                    mode === "compare"
                      ? "Filter by comparison outcome"
                      : "Filter by case status"
                  }
                >
                  {mode === "compare" && compareCounts !== null
                    ? COMPARE_FILTERS.map((filter) => (
                        <button
                          key={filter.value}
                          type="button"
                          className={`filter-chip ${
                            compareOutcomeFilter === filter.value
                              ? "filter-chip-active"
                              : ""
                          }`}
                          aria-pressed={compareOutcomeFilter === filter.value}
                          onClick={() => setCompareOutcomeFilter(filter.value)}
                        >
                          <span>{filter.label}</span>
                          <span className="filter-count">
                            {compareCounts[filter.value]}
                          </span>
                        </button>
                      ))
                    : singleCounts !== null
                      ? SINGLE_FILTERS.map((filter) => (
                          <button
                            key={filter.value}
                            type="button"
                            className={`filter-chip ${
                              singleStatusFilter === filter.value
                                ? "filter-chip-active"
                                : ""
                            }`}
                            aria-pressed={singleStatusFilter === filter.value}
                            onClick={() => setSingleStatusFilter(filter.value)}
                          >
                            <span>{filter.label}</span>
                            <span className="filter-count">
                              {singleCounts[filter.value]}
                            </span>
                          </button>
                        ))
                      : null}
                </div>

                <div className="search-box">
                  <label htmlFor="case-search" className="sr-only">
                    Search cases by ID, path, value, or error
                  </label>
                  <input
                    id="case-search"
                    type="search"
                    className="search-input"
                    placeholder="Search case ID, path, value, error..."
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                  />
                </div>
              </div>

              <div className="results-meta" aria-live="polite">
                <span>
                  Showing <strong>{visibleCaseIds.length}</strong> of{" "}
                  <strong>
                    {mode === "compare"
                      ? (comparison?.summary.total ?? 0)
                      : (singleSlot?.report.summary.total ?? 0)}
                  </strong>{" "}
                  cases
                </span>
                {(searchQuery.trim().length > 0 ||
                  (mode === "compare"
                    ? compareOutcomeFilter !== "all"
                    : singleStatusFilter !== "all")) && (
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => {
                      setSearchQuery("");
                      setCompareOutcomeFilter("all");
                      setSingleStatusFilter("all");
                    }}
                  >
                    Reset filters
                  </button>
                )}
              </div>
            </section>

            <div className="workspace-grid">
              <section className="panel list-panel" aria-label="Case list">
                {visibleCaseIds.length === 0 ? (
                  <div className="empty-list">
                    <p>
                      {(mode === "compare"
                        ? (comparison?.summary.total ?? 0)
                        : (singleSlot?.report.summary.total ?? 0)) === 0
                        ? "This report contains no cases."
                        : "No cases match the active filter and search query."}
                    </p>
                  </div>
                ) : (
                  <ul className="case-list">
                    {mode === "compare"
                      ? filteredComparedCases.map((item, index) => {
                          const isSelected = item.id === selectedCaseId;
                          return (
                            <li key={item.id}>
                              <button
                                ref={(el) => {
                                  caseButtonRefs.current[index] = el;
                                }}
                                type="button"
                                className={`case-row ${
                                  isSelected ? "case-row-selected" : ""
                                }`}
                                aria-current={isSelected ? "true" : undefined}
                                onClick={() => setSelectedCaseId(item.id)}
                                onKeyDown={(event) =>
                                  handleListKeyDown(event, index)
                                }
                              >
                                <div className="case-row-top">
                                  <span className="case-row-id mono">
                                    {item.id}
                                  </span>
                                  <DiffOutcomeBadge outcome={item.outcome} />
                                </div>
                                <div className="case-row-sub">
                                  <span>
                                    Baseline:{" "}
                                    {item.baseline
                                      ? item.baseline.status.toUpperCase()
                                      : "NONE"}
                                  </span>
                                  <span aria-hidden="true">→</span>
                                  <span>
                                    Candidate:{" "}
                                    {item.candidate
                                      ? item.candidate.status.toUpperCase()
                                      : "NONE"}
                                  </span>
                                </div>
                              </button>
                            </li>
                          );
                        })
                      : filteredSingleCases.map((item, index) => {
                          const isSelected = item.id === selectedCaseId;
                          return (
                            <li key={item.id}>
                              <button
                                ref={(el) => {
                                  caseButtonRefs.current[index] = el;
                                }}
                                type="button"
                                className={`case-row ${
                                  isSelected ? "case-row-selected" : ""
                                }`}
                                aria-current={isSelected ? "true" : undefined}
                                onClick={() => setSelectedCaseId(item.id)}
                                onKeyDown={(event) =>
                                  handleListKeyDown(event, index)
                                }
                              >
                                <div className="case-row-top">
                                  <span className="case-row-id mono">
                                    {item.id}
                                  </span>
                                  <CaseStatusBadge status={item.status} />
                                </div>
                                <div className="case-row-sub">
                                  <span>{formatDuration(item.durationMs)}</span>
                                  <span>
                                    {item.assertions.length}{" "}
                                    {item.assertions.length === 1
                                      ? "assertion"
                                      : "assertions"}
                                  </span>
                                </div>
                              </button>
                            </li>
                          );
                        })}
                  </ul>
                )}
              </section>

              <section className="detail-panel" aria-label="Case detail">
                {mode === "compare" && selectedComparedCase !== null ? (
                  <ComparedCaseDetail comparedCase={selectedComparedCase} />
                ) : mode === "single" && selectedSingleCase !== null ? (
                  <SingleCaseDetail caseReport={selectedSingleCase} />
                ) : (
                  <div className="panel empty-state">
                    <p className="empty-state-body">
                      Select a case from the list to inspect its details.
                    </p>
                  </div>
                )}
              </section>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
