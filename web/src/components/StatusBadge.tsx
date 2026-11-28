import type { CaseStatus } from "../../../src/types.js";
import type { ComparisonOutcome } from "../lib/compare.js";

export function CaseStatusBadge({ status }: { readonly status: CaseStatus }) {
  const meta: Record<CaseStatus, { symbol: string; label: string }> = {
    passed: { symbol: "✓", label: "PASS" },
    failed: { symbol: "✕", label: "FAIL" },
    error: { symbol: "!", label: "ERROR" },
  };
  const { symbol, label } = meta[status];

  return (
    <span className={`badge badge-status-${status}`}>
      <span aria-hidden="true" className="badge-symbol">
        {symbol}
      </span>
      <span>{label}</span>
    </span>
  );
}

export function AssertionBadge({ passed }: { readonly passed: boolean }) {
  return (
    <span className={`badge ${passed ? "badge-status-passed" : "badge-status-failed"}`}>
      <span aria-hidden="true" className="badge-symbol">
        {passed ? "✓" : "✕"}
      </span>
      <span>{passed ? "PASS" : "FAIL"}</span>
    </span>
  );
}

export function DiffOutcomeBadge({
  outcome,
}: {
  readonly outcome: ComparisonOutcome;
}) {
  const meta: Record<ComparisonOutcome, { symbol: string; label: string }> = {
    regression: { symbol: "↓", label: "REGRESSION" },
    fix: { symbol: "↑", label: "FIXED" },
    added: { symbol: "+", label: "ADDED" },
    removed: { symbol: "−", label: "REMOVED" },
    unchanged: { symbol: "=", label: "UNCHANGED" },
  };
  const { symbol, label } = meta[outcome];

  return (
    <span className={`badge badge-diff-${outcome}`}>
      <span aria-hidden="true" className="badge-symbol">
        {symbol}
      </span>
      <span>{label}</span>
    </span>
  );
}
