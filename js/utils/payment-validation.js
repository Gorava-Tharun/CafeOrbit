import { toDateSafe } from "./super-master-analytics.js";

export const PAYMENT_METHODS = Object.freeze([
  { key: "cash", label: "Cash", browserRecordable: true },
  { key: "upi", label: "UPI (Gateway Pending)", browserRecordable: false },
  { key: "card", label: "Card (Gateway Pending)", browserRecordable: false },
  { key: "online", label: "Online Payment (Gateway Pending)", browserRecordable: false },
]);

export const PAYMENT_STATUS_VALUES = Object.freeze([
  "pending",
  "successful",
  "failed",
  "refunded",
  "cancelled",
]);

export const PAYMENT_LEDGER_STATUS_META = Object.freeze({
  pending: { key: "pending", label: "Pending", badgeClass: "badge-warning" },
  successful: { key: "successful", label: "Successful", badgeClass: "badge-success" },
  failed: { key: "failed", label: "Failed", badgeClass: "badge-error" },
  refunded: { key: "refunded", label: "Refunded", badgeClass: "badge-neutral" },
  cancelled: { key: "cancelled", label: "Cancelled", badgeClass: "badge-error" },
});

export function normalizePaymentMethod(raw) {
  const key = String(raw || "cash").trim().toLowerCase();
  if (key === "upi" || key === "card" || key === "online" || key === "cash") return key;
  return "cash";
}

export function normalizeLedgerPaymentStatus(raw) {
  const key = String(raw || "pending").trim().toLowerCase();
  if (key === "paid" || key === "settled" || key === "captured" || key === "completed" || key === "successful") {
    return "successful";
  }
  if (key === "unpaid") return "pending";
  return Object.hasOwn(PAYMENT_LEDGER_STATUS_META, key) ? key : "pending";
}

export function isPaymentMethodBrowserSupported(method) {
  return normalizePaymentMethod(method) === "cash";
}

export function normalizePaymentRecord(docData, { includeCustomerDetails = false } = {}) {
  const id = String(docData?.paymentId || docData?.id || "");
  const method = normalizePaymentMethod(docData?.method || docData?.paymentMethod);
  const status = normalizeLedgerPaymentStatus(docData?.status || docData?.paymentStatus);
  const amount = Math.max(0, Number(docData?.amount) || 0);
  const refundedAmount = Math.max(0, Number(docData?.refundedAmount) || 0);
  const refundHistory = Array.isArray(docData?.refundHistory) ? docData.refundHistory : [];
  const methodMeta = PAYMENT_METHODS.find((m) => m.key === method) || PAYMENT_METHODS[0];
  const statusMeta = PAYMENT_LEDGER_STATUS_META[status] || PAYMENT_LEDGER_STATUS_META.pending;

  return {
    id,
    paymentId: id,
    orderId: String(docData?.orderId || ""),
    orderNumber: String(docData?.orderNumber || docData?.orderId || "—"),
    billId: String(docData?.billId || ""),
    billNumber: String(docData?.billNumber || docData?.billId || "—"),
    customerId: String(docData?.customerId || ""),
    customerLabel: includeCustomerDetails
      ? String(docData?.customerName || docData?.customerId || "Guest")
      : docData?.customerId
        ? "My Account"
        : "Guest",
    amount,
    refundedAmount,
    netReceived: Math.max(0, Number((amount - refundedAmount).toFixed(2))),
    method,
    methodLabel: methodMeta.label,
    status,
    statusMeta,
    transactionRef: String(docData?.transactionRef || (id ? id.toUpperCase() : "—")),
    recordedBy: String(docData?.recordedBy || "System"),
    recordedByRole: String(docData?.recordedByRole || "staff"),
    refundHistory,
    createdAt: docData?.createdAt || docData?.recordedAt || null,
    updatedAt: docData?.updatedAt || null,
  };
}

/**
 * Computes the 5 real Firestore Payment Dashboard KPI statistics.
 */
export function computePaymentDashboardMetrics(rawPayments = []) {
  const payments = rawPayments.map((p) => normalizePaymentRecord(p));

  let successfulPayments = 0;
  let pendingPayments = 0;
  let failedPayments = 0;
  let totalAmountReceived = 0;

  for (const pay of payments) {
    if (pay.status === "successful") {
      successfulPayments += 1;
      totalAmountReceived += pay.netReceived;
    } else if (pay.status === "pending") {
      pendingPayments += 1;
    } else if (pay.status === "failed") {
      failedPayments += 1;
    } else if (pay.status === "refunded") {
      totalAmountReceived += pay.netReceived;
    }
  }

  return {
    totalPayments: payments.length,
    successfulPayments,
    pendingPayments,
    failedPayments,
    totalAmountReceived: Number(totalAmountReceived.toFixed(2)),
  };
}

/**
 * Validates a manual refund request against the stored payment record.
 * Never permits refunds exceeding paid amount, non-cash automated refunds, or missing reason/ref.
 */
export function validateRefundDraft(payment, input) {
  const errors = {};
  const normalized = normalizePaymentRecord(payment);
  const amount = Number(input?.amount);
  const reason = String(input?.reason || "").trim();
  const reference = String(input?.reference || "").trim();

  if (normalized.method !== "cash") {
    errors.method =
      "Automated online/UPI/card refunds require a verified payment provider integration.";
  }

  if (normalized.status !== "successful") {
    errors.status = "Only Successful cash payments can be refunded.";
  }

  const remainingRefundable = Number(
    Math.max(0, normalized.amount - normalized.refundedAmount).toFixed(2)
  );

  if (!Number.isFinite(amount) || amount <= 0) {
    errors.amount = "Refund amount must be greater than ₹0.";
  } else if (amount > remainingRefundable) {
    errors.amount = `Refund amount cannot exceed remaining paid balance (${remainingRefundable}).`;
  }

  if (reason.length < 3) {
    errors.reason = "Refund reason is required (at least 3 characters).";
  }

  if (reference.length < 2) {
    errors.reference = "Refund reference or voucher number is required.";
  }

  const nextRefundedTotal = Number(
    (normalized.refundedAmount + (Number.isFinite(amount) ? amount : 0)).toFixed(2)
  );
  const isFullRefund = nextRefundedTotal >= normalized.amount;

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    sanitized: {
      amount: Number.isFinite(amount) ? Number(amount.toFixed(2)) : 0,
      reason,
      reference,
      nextRefundedTotal,
      isFullRefund,
      nextPaymentStatus: isFullRefund ? "refunded" : "successful",
    },
  };
}

function getLocalDateIso(value) {
  const d = toDateSafe(value);
  if (!d) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

export function filterPayments(
  rawPayments = [],
  { search = "", method = "all", status = "all", date = "", includeCustomerDetails = false } = {}
) {
  const query = String(search || "").trim().toLowerCase();
  const methodFilter = String(method || "all").toLowerCase();
  const statusFilter = String(status || "all").toLowerCase();
  const dateFilter = String(date || "").trim();

  const normalized = rawPayments.map((p) =>
    normalizePaymentRecord(p, { includeCustomerDetails })
  );

  const filtered = normalized.filter((pay) => {
    if (methodFilter !== "all" && pay.method !== methodFilter) return false;
    if (statusFilter !== "all" && pay.status !== statusFilter) return false;
    if (dateFilter && getLocalDateIso(pay.createdAt) !== dateFilter) return false;
    if (!query) return true;

    return [
      pay.paymentId,
      pay.orderId,
      pay.orderNumber,
      pay.billId,
      pay.billNumber,
      pay.transactionRef,
      pay.customerLabel,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(query);
  });

  filtered.sort(
    (a, b) => (toDateSafe(b.createdAt)?.getTime() || 0) - (toDateSafe(a.createdAt)?.getTime() || 0)
  );
  return filtered;
}
