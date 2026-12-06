import {
  ORDER_STATUS_BUCKETS,
  extractOrderAmount,
  normalizeOrderStatus,
  toDateSafe,
} from "./super-master-analytics.js";
import { normalizeBillRecord } from "./billing-validation.js";
import { normalizePaymentRecord, PAYMENT_METHODS } from "./payment-validation.js";

/**
 * Resolves inclusive [startMs, endMs] timestamps for a report period preset
 * (`daily`, `weekly`, `monthly`, `yearly`, `custom`, `all`).
 */
export function resolveDateRangeBounds(
  { preset = "all", startDate = "", endDate = "" } = {},
  referenceDate = new Date()
) {
  const endOfRef = new Date(referenceDate);
  endOfRef.setHours(23, 59, 59, 999);

  if (preset === "daily") {
    const start = new Date(referenceDate);
    start.setHours(0, 0, 0, 0);
    return { startMs: start.getTime(), endMs: endOfRef.getTime(), valid: true };
  }
  if (preset === "weekly") {
    const start = new Date(referenceDate);
    start.setDate(start.getDate() - 6);
    start.setHours(0, 0, 0, 0);
    return { startMs: start.getTime(), endMs: endOfRef.getTime(), valid: true };
  }
  if (preset === "monthly") {
    const start = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), 1);
    start.setHours(0, 0, 0, 0);
    return { startMs: start.getTime(), endMs: endOfRef.getTime(), valid: true };
  }
  if (preset === "yearly") {
    const start = new Date(referenceDate.getFullYear(), 0, 1);
    start.setHours(0, 0, 0, 0);
    return { startMs: start.getTime(), endMs: endOfRef.getTime(), valid: true };
  }
  if (preset === "custom") {
    const s = startDate ? new Date(`${startDate}T00:00:00`) : null;
    const e = endDate ? new Date(`${endDate}T23:59:59.999`) : null;
    if ((s && Number.isNaN(s.getTime())) || (e && Number.isNaN(e.getTime()))) {
      return { startMs: null, endMs: null, valid: false, error: "Invalid custom date." };
    }
    if (s && e && s.getTime() > e.getTime()) {
      return { startMs: null, endMs: null, valid: false, error: "Start date cannot be after end date." };
    }
    return {
      startMs: s ? s.getTime() : null,
      endMs: e ? e.getTime() : null,
      valid: true,
    };
  }
  return { startMs: null, endMs: null, valid: true };
}

function isWithinRange(dateVal, bounds) {
  if (bounds.startMs === null && bounds.endMs === null) return true;
  const d = toDateSafe(dateVal);
  if (!d) return false;
  const ms = d.getTime();
  if (bounds.startMs !== null && ms < bounds.startMs) return false;
  if (bounds.endMs !== null && ms > bounds.endMs) return false;
  return true;
}

/**
 * Computes comprehensive real-Firestore Sales, Collections, Pending, Refunds,
 * Order Breakdown, Top Items, and Payment Method metrics for the selected range.
 * Never treats unpaid bills or pending payments as collected revenue.
 */
export function computeComprehensiveReport(
  { orders = [], bills = [], payments = [] } = {},
  rangeOptions = {},
  referenceDate = new Date()
) {
  const bounds = resolveDateRangeBounds(rangeOptions, referenceDate);
  if (!bounds.valid) {
    return { valid: false, error: bounds.error };
  }

  const filteredOrders = orders.filter((o) =>
    isWithinRange(o?.createdAt || o?.orderedAt || o?.updatedAt, bounds)
  );
  const filteredBills = bills
    .map(normalizeBillRecord)
    .filter((b) => isWithinRange(b.createdAt, bounds));
  const filteredPayments = payments
    .map((p) => normalizePaymentRecord(p, { includeCustomerDetails: true }))
    .filter((p) => isWithinRange(p.createdAt, bounds));

  // Order counts & Sales value (excluding cancelled orders)
  const nonCancelledOrders = filteredOrders.filter(
    (o) => normalizeOrderStatus(o?.status) !== "cancelled"
  );
  const completedOrdersList = filteredOrders.filter(
    (o) => normalizeOrderStatus(o?.status) === "completed"
  );
  const cancelledOrdersList = filteredOrders.filter(
    (o) => normalizeOrderStatus(o?.status) === "cancelled"
  );

  const totalSales = Number(
    nonCancelledOrders.reduce((sum, o) => sum + extractOrderAmount(o), 0).toFixed(2)
  );
  const averageOrderValue = nonCancelledOrders.length > 0
    ? Number((totalSales / nonCancelledOrders.length).toFixed(2))
    : 0;

  // Discounts & Taxes from actual bills (falling back to unbilled orders if present)
  const billedOrderIds = new Set(filteredBills.map((b) => b.orderId).filter(Boolean));
  const unbilledOrders = nonCancelledOrders.filter((o) => !billedOrderIds.has(o.orderId || o.id));

  const discountsTotal = Number(
    (
      filteredBills.reduce((s, b) => s + b.discountAmount, 0) +
      unbilledOrders.reduce((s, o) => s + Math.max(0, Number(o?.discountAmount) || 0), 0)
    ).toFixed(2)
  );
  const taxesTotal = Number(
    (
      filteredBills.reduce((s, b) => s + b.taxAmount, 0) +
      unbilledOrders.reduce((s, o) => s + Math.max(0, Number(o?.taxAmount) || 0), 0)
    ).toFixed(2)
  );

  // Verified collections strictly from `payments` (`successful` & `refunded` net of refunds)
  let grossCollected = 0;
  let refundsTotal = 0;
  let netCollected = 0;
  let pendingPaymentsAmount = 0;

  for (const pay of filteredPayments) {
    if (pay.status === "successful" || pay.status === "refunded") {
      grossCollected += pay.amount;
      refundsTotal += pay.refundedAmount;
      netCollected += pay.netReceived;
    } else if (pay.status === "pending") {
      pendingPaymentsAmount += pay.amount;
    }
  }

  // Unpaid bills without a pending payment record also count as Pending Receivable (NOT collected)
  const pendingPaymentBillIds = new Set(
    filteredPayments.filter((p) => p.status === "pending").map((p) => p.billId).filter(Boolean)
  );
  for (const bill of filteredBills) {
    if (bill.paymentStatus !== "paid" && bill.paymentStatus !== "refunded" && !pendingPaymentBillIds.has(bill.billId)) {
      pendingPaymentsAmount += bill.finalPayableAmount;
    }
  }

  // Order Status Breakdown
  const statusMap = new Map(
    ORDER_STATUS_BUCKETS.map((b) => [b.key, { ...b, count: 0, amount: 0 }])
  );
  for (const o of filteredOrders) {
    const key = normalizeOrderStatus(o?.status);
    const entry = statusMap.get(key);
    if (entry) {
      entry.count += 1;
      entry.amount = Number((entry.amount + extractOrderAmount(o)).toFixed(2));
    }
  }

  // Top Selling Items across non-cancelled orders in range
  const itemAgg = new Map();
  for (const o of nonCancelledOrders) {
    if (!Array.isArray(o?.items)) continue;
    for (const item of o.items) {
      const name = String(item?.name || item?.title || "").trim();
      if (!name) continue;
      const qty = Math.max(1, Number(item?.quantity ?? item?.qty ?? 1) || 1);
      const price = Math.max(0, Number(item?.price ?? item?.unitPrice ?? 0) || 0);
      const cur = itemAgg.get(name) || { name, quantity: 0, revenue: 0 };
      cur.quantity += qty;
      cur.revenue = Number((cur.revenue + price * qty).toFixed(2));
      itemAgg.set(name, cur);
    }
  }
  const topItems = [...itemAgg.values()].sort(
    (a, b) => b.quantity - a.quantity || b.revenue - a.revenue
  );

  // Payment Method Breakdown
  const methodAgg = new Map(
    PAYMENT_METHODS.map((m) => [m.key, { key: m.key, label: m.label, count: 0, netAmount: 0 }])
  );
  for (const pay of filteredPayments) {
    if (pay.status === "successful" || pay.status === "refunded") {
      const m = methodAgg.get(pay.method);
      if (m) {
        m.count += 1;
        m.netAmount = Number((m.netAmount + pay.netReceived).toFixed(2));
      }
    }
  }

  return {
    valid: true,
    summary: {
      totalSales,
      totalOrders: filteredOrders.length,
      completedOrders: completedOrdersList.length,
      cancelledOrders: cancelledOrdersList.length,
      averageOrderValue,
      discountsTotal,
      taxesTotal,
      grossCollected: Number(grossCollected.toFixed(2)),
      refundsTotal: Number(refundsTotal.toFixed(2)),
      netCollected: Number(netCollected.toFixed(2)),
      pendingPaymentsAmount: Number(pendingPaymentsAmount.toFixed(2)),
    },
    statusBreakdown: [...statusMap.values()],
    topItems,
    methodBreakdown: [...methodAgg.values()],
    filteredOrders,
  };
}

function escapeCsvCell(val) {
  const s = String(val ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Generates clean CSV text for the filtered Sales & Order Report.
 */
export function buildSalesReportCsv(report) {
  const s = report?.summary || {};
  const lines = [
    ["CafeOrbit Sales & Analytics Report"].map(escapeCsvCell).join(","),
    ["Metric", "Value (INR / Count)"].join(","),
    ["Total Sales Value", s.totalSales ?? 0].join(","),
    ["Total Orders", s.totalOrders ?? 0].join(","),
    ["Completed Orders", s.completedOrders ?? 0].join(","),
    ["Cancelled Orders", s.cancelledOrders ?? 0].join(","),
    ["Average Order Value", s.averageOrderValue ?? 0].join(","),
    ["Discounts", s.discountsTotal ?? 0].join(","),
    ["Taxes", s.taxesTotal ?? 0].join(","),
    ["Refunds", s.refundsTotal ?? 0].join(","),
    ["Net Payments Collected", s.netCollected ?? 0].join(","),
    ["Pending / Unpaid Receivable", s.pendingPaymentsAmount ?? 0].join(","),
    "",
    ["Order ID", "Customer", "Status", "Payment Status", "Amount", "Date"].join(","),
  ];

  for (const ord of report?.filteredOrders || []) {
    const dt = toDateSafe(ord?.createdAt || ord?.orderedAt)?.toISOString() || "";
    lines.push(
      [
        ord.orderNumber || ord.id || "",
        ord.customerName || ord.customerEmail || "Guest",
        normalizeOrderStatus(ord.status),
        ord.paymentStatus || "pending",
        extractOrderAmount(ord),
        dt,
      ]
        .map(escapeCsvCell)
        .join(",")
    );
  }

  return lines.join("\n");
}
