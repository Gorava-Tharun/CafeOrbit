import { extractOrderAmount, toDateSafe } from "./super-master-analytics.js";
import { normalizeOrderRecord, normalizePaymentStatus } from "./order-validation.js";

/**
 * Recalculates bill breakdown strictly from stored order items and optional
 * `cafeSettings` tax configuration—never accepts arbitrary browser totals.
 */
export function computeBillBreakdownFromOrder(orderDoc, cafeSettings = {}) {
  const order = normalizeOrderRecord(orderDoc, { includeCustomerPhone: true });
  const subtotal = order.items.length > 0
    ? Number(order.items.reduce((sum, i) => sum + i.lineTotal, 0).toFixed(2))
    : extractOrderAmount(orderDoc);
  const existingOrderDiscount = Math.max(0, Number(order.discountAmount) || 0);
  const defaultDiscPct = cafeSettings?.defaultDiscountEnabled
    ? Math.max(0, Math.min(100, Number(cafeSettings?.defaultDiscountPercent) || 0))
    : 0;
  const rawDiscount =
    existingOrderDiscount > 0
      ? existingOrderDiscount
      : Number(((subtotal * defaultDiscPct) / 100).toFixed(2));
  const discountAmount = Math.min(subtotal, rawDiscount);
  const taxableBase = Math.max(0, subtotal - discountAmount);

  const rawTaxRate = Math.max(0, Number(cafeSettings?.taxRate ?? cafeSettings?.gstRate ?? 0) || 0);
  const isTaxEnabled =
    typeof cafeSettings?.taxEnabled === "boolean" ? cafeSettings.taxEnabled : rawTaxRate > 0;
  const taxRate = isTaxEnabled ? rawTaxRate : 0;
  const taxName = String(cafeSettings?.taxName || "Tax").trim() || "Tax";
  const taxAmount = Number(((taxableBase * taxRate) / 100).toFixed(2));
  const finalPayableAmount = Number((taxableBase + taxAmount).toFixed(2));

  return {
    order,
    subtotal,
    discountAmount,
    taxName,
    taxRate,
    taxAmount,
    currencySymbol: String(cafeSettings?.currencySymbol || "₹"),
    finalPayableAmount,
  };
}

export function normalizeBillRecord(docData) {
  const id = String(docData?.billId || docData?.id || "");
  const paymentStatus = normalizePaymentStatus(docData?.paymentStatus || "pending");
  const finalAmount = Number.isFinite(Number(docData?.finalPayableAmount))
    ? Number(docData.finalPayableAmount)
    : extractOrderAmount(docData);

  return {
    id,
    billId: id,
    billNumber: String(docData?.billNumber || (id ? id.toUpperCase() : "—")),
    orderId: String(docData?.orderId || ""),
    orderNumber: String(docData?.orderNumber || docData?.orderId || "—"),
    customerId: String(docData?.customerId || ""),
    customerName: String(docData?.customerName || "Guest Customer"),
    customerEmail: String(docData?.customerEmail || ""),
    customerPhone: String(docData?.customerPhone || "—"),
    cafeName: String(docData?.cafeName || "CafeOrbit – Smart Cafe Management System"),
    cafeLogoUrl: String(docData?.cafeLogoUrl || ""),
    cafeAddress: String(docData?.cafeAddress || "CafeOrbit Flagship Storefront"),
    cafePhone: String(docData?.cafePhone || ""),
    cafeEmail: String(docData?.cafeEmail || ""),
    cafeWebsite: String(docData?.cafeWebsite || ""),
    cafeGst: String(docData?.cafeGst || ""),
    currencySymbol: String(docData?.currencySymbol || "₹"),
    taxName: String(docData?.taxName || "Tax"),
    billFooterMessage: String(
      docData?.billFooterMessage || "Thank you for dining with CafeOrbit! Fresh craft, every cup."
    ),
    items: Array.isArray(docData?.items) ? docData.items : [],
    subtotal: Number(docData?.subtotal) || finalAmount,
    discountAmount: Math.max(0, Number(docData?.discountAmount) || 0),
    taxRate: Math.max(0, Number(docData?.taxRate) || 0),
    taxAmount: Math.max(0, Number(docData?.taxAmount) || 0),
    finalPayableAmount: Math.max(0, finalAmount),
    paymentStatus,
    paymentMethod: String(docData?.paymentMethod || "pending"),
    generatedBy: String(docData?.generatedBy || "Staff"),
    createdAt: docData?.createdAt || docData?.billedAt || null,
    updatedAt: docData?.updatedAt || null,
  };
}

function getLocalDateIso(value) {
  const d = toDateSafe(value);
  if (!d) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

/**
 * Computes the 5 real Firestore Billing Dashboard KPIs.
 */
export function computeBillingDashboardMetrics(rawBills = [], referenceDate = new Date()) {
  const todayIso = getLocalDateIso(referenceDate);
  const bills = rawBills.map(normalizeBillRecord);

  let todayBills = 0;
  let paidBills = 0;
  let unpaidBills = 0;
  let totalBilledAmount = 0;

  for (const bill of bills) {
    if (getLocalDateIso(bill.createdAt) === todayIso) {
      todayBills += 1;
    }
    if (bill.paymentStatus === "paid") {
      paidBills += 1;
    } else if (bill.paymentStatus !== "refunded") {
      unpaidBills += 1;
    }
    if (bill.paymentStatus !== "refunded") {
      totalBilledAmount += bill.finalPayableAmount;
    }
  }

  return {
    totalBills: bills.length,
    todayBills,
    paidBills,
    unpaidBills,
    totalBilledAmount: Number(totalBilledAmount.toFixed(2)),
  };
}

export function findEligibleOrdersForBilling(rawOrders = [], rawBills = []) {
  const billedOrderIds = new Set(
    rawBills.map((b) => String(b?.orderId || "")).filter(Boolean)
  );
  return rawOrders
    .map((o) => normalizeOrderRecord(o, { includeCustomerPhone: true }))
    .filter(
      (order) =>
        order.orderStatus !== "cancelled" && !billedOrderIds.has(order.id)
    );
}

export function filterBills(
  rawBills = [],
  { search = "", paymentStatus = "all", date = "" } = {}
) {
  const query = String(search || "").trim().toLowerCase();
  const statusFilter = String(paymentStatus || "all").toLowerCase();
  const dateFilter = String(date || "").trim();

  const normalized = rawBills.map(normalizeBillRecord);
  const filtered = normalized.filter((bill) => {
    if (statusFilter === "paid" && bill.paymentStatus !== "paid") return false;
    if (statusFilter === "unpaid" && bill.paymentStatus === "paid") return false;
    if (dateFilter && getLocalDateIso(bill.createdAt) !== dateFilter) return false;
    if (!query) return true;
    return [bill.billId, bill.billNumber, bill.orderId, bill.orderNumber, bill.customerName]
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
