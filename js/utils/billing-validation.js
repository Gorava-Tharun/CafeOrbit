import { extractOrderAmount, toDateSafe } from "./super-master-analytics.js";
import { effectiveItemPrice } from "./menu-validation.js";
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

/**
 * Shared order-level pricing breakdown built directly on `computeBillBreakdownFromOrder`
 * so Customer checkout, Cashier POS creation, and Billing enforce identical math.
 */
export function computeOrderPricingSummary(
  lineItems = [],
  cafeSettings = {},
  { discountPercent = 0, maxDiscountPercent = 100 } = {}
) {
  const safeItems = Array.isArray(lineItems) ? lineItems : [];
  const rawSubtotal = Number(
    safeItems.reduce((sum, item) => sum + Number(item?.lineTotal ?? (Number(item?.unitPrice || 0) * Number(item?.quantity || 0))), 0).toFixed(2)
  );
  const clampedManualPct = Math.min(
    maxDiscountPercent,
    Math.max(0, Number(discountPercent) || 0)
  );
  const explicitDiscount =
    clampedManualPct > 0
      ? Number(((rawSubtotal * clampedManualPct) / 100).toFixed(2))
      : 0;

  // Enforce maxDiscountPercent ceiling even when applying store-wide defaultDiscountPercent
  const effectiveSettings =
    maxDiscountPercent < 100 && cafeSettings?.defaultDiscountEnabled
      ? {
          ...cafeSettings,
          defaultDiscountPercent: Math.min(
            maxDiscountPercent,
            Math.max(0, Number(cafeSettings.defaultDiscountPercent) || 0)
          ),
        }
      : cafeSettings;

  const breakdown = computeBillBreakdownFromOrder(
    { items: safeItems, discountAmount: explicitDiscount },
    effectiveSettings
  );

  const appliedDiscountPercent =
    clampedManualPct > 0
      ? clampedManualPct
      : effectiveSettings?.defaultDiscountEnabled && breakdown.subtotal > 0
        ? Math.min(maxDiscountPercent, Math.max(0, Number(effectiveSettings.defaultDiscountPercent) || 0))
        : 0;

  return {
    items: safeItems,
    subtotal: breakdown.subtotal,
    discountAmount: breakdown.discountAmount,
    appliedDiscountPercent,
    taxName: breakdown.taxName,
    taxRate: breakdown.taxRate,
    taxAmount: breakdown.taxAmount,
    currencySymbol: breakdown.currencySymbol,
    totalAmount: breakdown.finalPayableAmount,
  };
}

/**
 * Unified cart/POS pricing calculator shared across Customer checkout and Cashier POS.
 */
export function computeCartPricingBreakdown(
  cartEntries = [],
  itemLookup = new Map(),
  cafeSettings = {},
  { discountPercent = 0, maxDiscountPercent = 100 } = {}
) {
  let count = 0;
  const lineItems = [];
  const getProduct = (id) =>
    itemLookup instanceof Map ? itemLookup.get(id) : itemLookup?.[id];

  for (const entry of cartEntries) {
    const product = getProduct(entry?.id);
    if (!product) continue;
    const qty = Number(entry?.qty ?? entry?.quantity ?? 0);
    if (!Number.isInteger(qty) || qty <= 0) continue;
    const variantLabel = String(entry?.variantLabel || "").trim();
    const unitPrice = effectiveItemPrice(product, variantLabel);
    const displayName = variantLabel ? `${product.name} (${variantLabel})` : product.name;
    count += qty;
    lineItems.push({
      itemId: product.itemId || product.id,
      name: displayName,
      variantLabel,
      quantity: qty,
      unitPrice,
      lineTotal: Number((unitPrice * qty).toFixed(2)),
    });
  }

  return {
    count,
    ...computeOrderPricingSummary(lineItems, cafeSettings, {
      discountPercent,
      maxDiscountPercent,
    }),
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
