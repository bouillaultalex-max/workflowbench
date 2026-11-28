export interface EmailTriageInput {
  readonly from?: string;
  readonly subject: string;
  readonly body: string;
}

export interface EmailTriageOutput {
  readonly category: "shipping" | "billing" | "account" | "general";
  readonly priority: "low" | "normal" | "high";
  readonly orderId?: string;
  readonly needsHumanReview: boolean;
}

const ORDER_ID_PATTERN = /\bORD-\d{4,}\b/;

const SHIPPING_KEYWORDS = [
  "parcel",
  "delivery",
  "delivered",
  "track",
  "shipment",
  "shipping",
  "package",
];

const BILLING_KEYWORDS = [
  "refund",
  "invoice",
  "charge",
  "charged",
  "payment",
  "billing",
  "receipt",
];

const ACCOUNT_KEYWORDS = ["password", "login", "account", "sign in"];

const HIGH_PRIORITY_KEYWORDS = ["urgent", "asap", "immediately"];

function includesAny(text: string, keywords: readonly string[]): boolean {
  return keywords.some((keyword) => text.includes(keyword));
}

export function isValidEmailTriageInput(
  value: unknown,
): value is EmailTriageInput {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record["subject"] !== "string" ||
    typeof record["body"] !== "string"
  ) {
    return false;
  }
  if (record["from"] !== undefined && typeof record["from"] !== "string") {
    return false;
  }
  return true;
}

/**
 * Deterministic simulated baseline email triage workflow.
 *
 * Intentionally evaluates shipping keywords before billing keywords, which
 * causes a refund email that mentions a delivered parcel to be misclassified
 * as "shipping" instead of "billing".
 */
export function triageEmailBaseline(input: EmailTriageInput): EmailTriageOutput {
  const combined = `${input.subject}\n${input.body}`;
  const lower = combined.toLowerCase();

  let category: EmailTriageOutput["category"] = "general";
  if (includesAny(lower, SHIPPING_KEYWORDS)) {
    category = "shipping";
  } else if (includesAny(lower, BILLING_KEYWORDS)) {
    category = "billing";
  } else if (includesAny(lower, ACCOUNT_KEYWORDS)) {
    category = "account";
  }

  const priority: EmailTriageOutput["priority"] = includesAny(
    lower,
    HIGH_PRIORITY_KEYWORDS,
  )
    ? "high"
    : "normal";

  const orderMatch = combined.match(ORDER_ID_PATTERN);
  const orderId = orderMatch?.[0];

  return {
    category,
    priority,
    ...(orderId !== undefined ? { orderId } : {}),
    needsHumanReview: category === "general",
  };
}

/**
 * Deterministic simulated candidate email triage workflow.
 *
 * Fixes the baseline billing-vs-shipping precedence bug (2 fixes on the 20-case
 * fixture), while intentionally introducing 1 controlled regression: inventing
 * a placeholder orderId ("ORD-0000") when a parcel-tracking email has no order
 * reference.
 */
export function triageEmailCandidate(
  input: EmailTriageInput,
): EmailTriageOutput {
  const combined = `${input.subject}\n${input.body}`;
  const lower = combined.toLowerCase();

  let category: EmailTriageOutput["category"] = "general";
  if (includesAny(lower, BILLING_KEYWORDS)) {
    category = "billing";
  } else if (includesAny(lower, SHIPPING_KEYWORDS)) {
    category = "shipping";
  } else if (includesAny(lower, ACCOUNT_KEYWORDS)) {
    category = "account";
  }

  const priority: EmailTriageOutput["priority"] = includesAny(
    lower,
    HIGH_PRIORITY_KEYWORDS,
  )
    ? "high"
    : "normal";

  const orderMatch = combined.match(ORDER_ID_PATTERN);
  let orderId = orderMatch?.[0];

  if (
    orderId === undefined &&
    category === "shipping" &&
    lower.includes("track my parcel")
  ) {
    orderId = "ORD-0000";
  }

  return {
    category,
    priority,
    ...(orderId !== undefined ? { orderId } : {}),
    needsHumanReview: category === "general",
  };
}
