import {
  ORDER_STATUS_BUCKETS,
  extractOrderAmount,
  normalizeOrderStatus,
  toDateSafe,
} from "./super-master-analytics.js";
import { USER_ROLES } from "./constants.js";

export const VALID_ORDER_STATUSES = Object.freeze(
  ORDER_STATUS_BUCKETS.map((b) => b.key)
);

/**
 * Strict order state transition graph:
 * pending -> accepted | cancelled
 * accepted -> preparing | cancelled
 * preparing -> ready | cancelled
 * ready -> completed | cancelled
 * completed / cancelled -> terminal
 */
export const ALLOWED_ORDER_TRANSITIONS = Object.freeze({
  pending: ["accepted", "cancelled"],
  accepted: ["preparing", "cancelled"],
  preparing: ["ready", "cancelled"],
  ready: ["completed", "cancelled"],
  completed: [],
  cancelled: [],
});

export const ROLE_PERMITTED_ORDER_TARGETS = Object.freeze({
  [USER_ROLES.SUPER_MASTER]: ["accepted", "preparing", "ready", "completed", "cancelled"],
  [USER_ROLES.CHEF]: ["accepted", "preparing", "ready"],
  [USER_ROLES.CASHIER]: ["accepted", "completed", "cancelled"],
  [USER_ROLES.USER]: [],
});

export const PAYMENT_STATUS_META = Object.freeze({
  paid: { key: "paid", label: "Paid", badgeClass: "badge-success" },
  pending: { key: "pending", label: "Pending", badgeClass: "badge-warning" },
  partial: { key: "partial", label: "Partial", badgeClass: "badge-gold" },
  failed: { key: "failed", label: "Failed", badgeClass: "badge-error" },
  refunded: { key: "refunded", label: "Refunded", badgeClass: "badge-neutral" },
});

export function normalizePaymentStatus(raw) {
  const key = String(raw || "pending").trim().toLowerCase();
  if (key === "settled" || key === "captured" || key === "completed") return "paid";
  if (key === "unpaid") return "pending";
  return Object.hasOwn(PAYMENT_STATUS_META, key) ? key : "pending";
}

/**
 * Validates whether `actorRole` is permitted to transition an order from
 * `currentStatus` to `nextStatus`.
 */
export function canTransitionOrderStatus(currentStatus, nextStatus, actorRole) {
  const from = normalizeOrderStatus(currentStatus);
  const to = String(nextStatus || "").trim().toLowerCase();
  const allowedNext = ALLOWED_ORDER_TRANSITIONS[from] || [];
  const roleTargets = ROLE_PERMITTED_ORDER_TARGETS[actorRole] || [];
  return allowedNext.includes(to) && roleTargets.includes(to);
}

/**
 * Normalizes a Firestore `orders` document, exposing customer phone only when
 * `includeCustomerPhone === true` (verified staff/owner context).
 */
export function normalizeOrderRecord(docData, { includeCustomerPhone = false } = {}) {
  const id = String(docData?.orderId || docData?.id || "");
  const orderNumber = String(docData?.orderNumber || (id ? `#${id.slice(0, 8)}` : "—"));
  const items = Array.isArray(docData?.items)
    ? docData.items.map((item) => {
        const qty = Math.max(1, Number(item?.quantity ?? item?.qty ?? 1) || 1);
        const unitPrice = Math.max(0, Number(item?.price ?? item?.unitPrice ?? 0) || 0);
        return {
          itemId: String(item?.itemId || item?.id || ""),
          name: String(item?.name || item?.title || "Menu Item"),
          quantity: qty,
          unitPrice,
          lineTotal: Number((unitPrice * qty).toFixed(2)),
        };
      })
    : [];

  const computedSubtotal = items.reduce((sum, i) => sum + i.lineTotal, 0);
  const subtotal = Number.isFinite(Number(docData?.subtotal))
    ? Number(docData.subtotal)
    : Number(computedSubtotal.toFixed(2));
  const taxAmount = Math.max(0, Number(docData?.taxAmount) || 0);
  const discountAmount = Math.max(0, Number(docData?.discountAmount) || 0);
  const totalAmount = extractOrderAmount(docData);

  const totalQuantity = items.reduce((sum, i) => sum + i.quantity, 0);
  const itemsSummary = items.length
    ? items.map((i) => `${i.quantity}× ${i.name}`).join(", ")
    : "—";

  const orderStatus = normalizeOrderStatus(docData?.status);
  const paymentStatus = normalizePaymentStatus(docData?.paymentStatus || docData?.payment?.status);
  const rawPhone = String(docData?.customerPhone || docData?.phone || "").trim();

  const timeline = Array.isArray(docData?.timeline) && docData.timeline.length > 0
    ? docData.timeline
    : [
        {
          status: orderStatus,
          actor: docData?.customerName || "System",
          actorRole: "user",
          timestamp: toDateSafe(docData?.createdAt || docData?.orderedAt)?.toISOString() || null,
          note: "Order recorded",
        },
      ];

  return {
    id,
    orderId: id,
    orderNumber,
    customerId: String(docData?.customerId || ""),
    customerName: String(docData?.customerName || docData?.customerEmail || "Guest Customer"),
    customerEmail: String(docData?.customerEmail || ""),
    customerPhone: includeCustomerPhone ? rawPhone || "—" : "Restricted",
    items,
    itemsSummary,
    totalQuantity,
    subtotal,
    taxAmount,
    discountAmount,
    totalAmount,
    paymentStatus,
    paymentMeta: PAYMENT_STATUS_META[paymentStatus] || PAYMENT_STATUS_META.pending,
    paymentMethod: String(docData?.paymentMethod || "—"),
    orderStatus,
    orderStatusMeta:
      ORDER_STATUS_BUCKETS.find((b) => b.key === orderStatus) || ORDER_STATUS_BUCKETS[0],
    orderType: String(docData?.orderType || docData?.tableNumber || "Counter Pickup"),
    tableNumber: String(docData?.tableNumber || ""),
    notes: String(docData?.notes || ""),
    timeline,
    createdAt: docData?.createdAt || docData?.orderedAt || null,
    updatedAt: docData?.updatedAt || null,
  };
}

/**
 * Computes all 6 real Firestore Order Dashboard KPI counts plus Accepted count.
 */
export function computeOrderDashboardMetrics(rawOrders = []) {
  const counts = {
    totalOrders: rawOrders.length,
    pendingOrders: 0,
    acceptedOrders: 0,
    preparingOrders: 0,
    readyOrders: 0,
    completedOrders: 0,
    cancelledOrders: 0,
  };

  for (const raw of rawOrders) {
    const status = normalizeOrderStatus(raw?.status);
    if (status === "pending") counts.pendingOrders += 1;
    else if (status === "accepted") counts.acceptedOrders += 1;
    else if (status === "preparing") counts.preparingOrders += 1;
    else if (status === "ready") counts.readyOrders += 1;
    else if (status === "completed") counts.completedOrders += 1;
    else if (status === "cancelled") counts.cancelledOrders += 1;
  }

  return counts;
}

export function validateOrderStatusValue(status) {
  return VALID_ORDER_STATUSES.includes(String(status || "").trim().toLowerCase());
}

export function validatePaymentStatusValue(status) {
  return Object.hasOwn(PAYMENT_STATUS_META, String(status || "").trim().toLowerCase());
}

function sameLocalDate(dateA, yyyyMmDd) {
  const d = toDateSafe(dateA);
  if (!d || !yyyyMmDd) return false;
  const isoLocal = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
  return isoLocal === yyyyMmDd;
}

/**
 * Filters and sorts normalized orders by Order ID / customer name, order status,
 * payment status, date (YYYY-MM-DD), or amount/time.
 */
export function filterAndSortOrdersDetailed(
  rawOrders = [],
  {
    search = "",
    status = "all",
    paymentStatus = "all",
    date = "",
    sort = "newest",
    includeCustomerPhone = false,
  } = {}
) {
  const query = String(search || "").trim().toLowerCase();
  const statusFilter = String(status || "all").toLowerCase();
  const payFilter = String(paymentStatus || "all").toLowerCase();
  const dateFilter = String(date || "").trim();

  const normalized = rawOrders.map((o) =>
    normalizeOrderRecord(o, { includeCustomerPhone })
  );

  const filtered = normalized.filter((order) => {
    if (statusFilter !== "all" && order.orderStatus !== statusFilter) return false;
    if (payFilter !== "all" && order.paymentStatus !== payFilter) return false;
    if (dateFilter && !sameLocalDate(order.createdAt, dateFilter)) return false;
    if (!query) return true;

    const haystack = [
      order.id,
      order.orderNumber,
      order.customerName,
      order.customerEmail,
      order.itemsSummary,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  });

  filtered.sort((a, b) => {
    const timeA = toDateSafe(a.createdAt || a.updatedAt)?.getTime() || 0;
    const timeB = toDateSafe(b.createdAt || b.updatedAt)?.getTime() || 0;
    switch (sort) {
      case "oldest":
        return timeA - timeB;
      case "amount-desc":
        return b.totalAmount - a.totalAmount;
      case "amount-asc":
        return a.totalAmount - b.totalAmount;
      case "newest":
      default:
        return timeB - timeA;
    }
  });

  return filtered;
}
