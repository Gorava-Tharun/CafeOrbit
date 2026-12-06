import { USER_ROLES } from "./constants.js";
import { validateIndianMobile } from "./validation.js";
import { normalizeIndianPhone } from "../services/firestore-service.js";
import { extractOrderAmount, normalizeOrderStatus, toDateSafe } from "./super-master-analytics.js";
import { normalizeBillRecord } from "./billing-validation.js";
import { normalizePaymentRecord } from "./payment-validation.js";

function getLocalDateIso(value) {
  const d = toDateSafe(value);
  if (!d) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

/**
 * Strips any sensitive auth fields and normalizes a customer doc from `users`.
 */
export function normalizeCustomerRecord(docData, { includePhone = false } = {}) {
  const uid = String(docData?.uid || docData?.id || "");
  return {
    uid,
    id: uid,
    fullName: String(docData?.fullName || docData?.displayName || "CafeOrbit Customer"),
    email: String(docData?.email || ""),
    phone: includePhone ? String(docData?.phone || "—") : "Restricted",
    role: String(docData?.role || USER_ROLES.USER),
    isActive: docData?.isActive !== false,
    notes: String(docData?.notes || ""),
    createdAt: docData?.createdAt || null,
    updatedAt: docData?.updatedAt || null,
  };
}

/**
 * Aggregates real orders, bills, payments, completed order count, verified spending,
 * and recent activity strictly from Firestore collections for a customer.
 */
export function computeCustomerEngagement(
  rawCustomer,
  rawOrders = [],
  rawBills = [],
  rawPayments = [],
  { includePhone = false } = {}
) {
  const customer = normalizeCustomerRecord(rawCustomer, { includePhone });
  const uid = customer.uid;

  const orders = rawOrders
    .filter((o) => String(o?.customerId || "") === uid)
    .sort((a, b) => (toDateSafe(b.createdAt)?.getTime() || 0) - (toDateSafe(a.createdAt)?.getTime() || 0));

  const bills = rawBills
    .map(normalizeBillRecord)
    .filter((b) => b.customerId === uid)
    .sort((a, b) => (toDateSafe(b.createdAt)?.getTime() || 0) - (toDateSafe(a.createdAt)?.getTime() || 0));

  const payments = rawPayments
    .map((p) => normalizePaymentRecord(p, { includeCustomerDetails: includePhone }))
    .filter((p) => p.customerId === uid)
    .sort((a, b) => (toDateSafe(b.createdAt)?.getTime() || 0) - (toDateSafe(a.createdAt)?.getTime() || 0));

  const completedOrders = orders.filter((o) => normalizeOrderStatus(o.status) === "completed");
  const totalSpending = Number(
    completedOrders
      .reduce((sum, o) => sum + extractOrderAmount(o), 0)
      .toFixed(2)
  );

  const activity = [];
  if (customer.createdAt) {
    activity.push({
      type: "registration",
      summary: "Customer account registered",
      timestamp: customer.createdAt,
    });
  }
  orders.slice(0, 5).forEach((o) => {
    activity.push({
      type: "order",
      summary: `Placed order ${o.orderNumber || o.id} (${normalizeOrderStatus(o.status)})`,
      timestamp: o.createdAt || o.updatedAt,
    });
  });
  payments.slice(0, 5).forEach((p) => {
    activity.push({
      type: "payment",
      summary: `Payment ${p.paymentId} (${p.statusMeta.label})`,
      timestamp: p.createdAt,
    });
  });
  activity.sort((a, b) => (toDateSafe(b.timestamp)?.getTime() || 0) - (toDateSafe(a.timestamp)?.getTime() || 0));

  return {
    ...customer,
    orders,
    bills,
    payments,
    totalOrders: orders.length,
    completedOrdersCount: completedOrders.length,
    totalSpending,
    recentActivity: activity.slice(0, 8),
  };
}

/**
 * Computes the 4 real Firestore Customer Dashboard KPIs.
 */
export function computeCustomerDashboardMetrics(
  rawUsers = [],
  rawOrders = [],
  referenceDate = new Date()
) {
  const customers = rawUsers.filter((u) => !u?.role || u.role === USER_ROLES.USER);
  const sevenDaysAgoMs = referenceDate.getTime() - 7 * 24 * 60 * 60 * 1000;
  const orderCustomerIds = new Set(
    rawOrders.map((o) => String(o?.customerId || "")).filter(Boolean)
  );

  let activeCustomers = 0;
  let newCustomers = 0;
  let customersWithOrders = 0;

  for (const raw of customers) {
    const uid = String(raw?.uid || raw?.id || "");
    if (raw?.isActive !== false) activeCustomers += 1;
    const regMs = toDateSafe(raw?.createdAt)?.getTime() || 0;
    if (regMs >= sevenDaysAgoMs && regMs <= referenceDate.getTime()) {
      newCustomers += 1;
    }
    if (uid && orderCustomerIds.has(uid)) {
      customersWithOrders += 1;
    }
  }

  return {
    totalCustomers: customers.length,
    activeCustomers,
    newCustomers,
    customersWithOrders,
  };
}

export function validateCustomerProfileEdit(input) {
  const errors = {};
  const fullName = String(input?.fullName || "").trim();
  const rawPhone = String(input?.phone || "").trim();
  const notes = String(input?.notes || "").trim();

  if (fullName.length < 2) {
    errors.fullName = "Full name is required (at least 2 characters).";
  }
  if (!rawPhone || !validateIndianMobile(rawPhone)) {
    errors.phone = "Enter a valid 10-digit Indian mobile number starting with 6–9.";
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    sanitized: {
      fullName,
      phone: !errors.phone ? normalizeIndianPhone(rawPhone) : rawPhone,
      notes,
    },
  };
}

/**
 * Checks whether a customer record is referenced by any order, bill, or payment.
 * Referenced customers must never be hard-deleted.
 */
export function canSafelyDeactivateOnly(engagement) {
  return (
    (engagement?.orders?.length || 0) > 0 ||
    (engagement?.bills?.length || 0) > 0 ||
    (engagement?.payments?.length || 0) > 0
  );
}

export function filterAndSortCustomers(
  engagedCustomers = [],
  { search = "", status = "all", date = "", sort = "newest" } = {}
) {
  const query = String(search || "").trim().toLowerCase();
  const statusFilter = String(status || "all").toLowerCase();
  const dateFilter = String(date || "").trim();

  const filtered = engagedCustomers.filter((c) => {
    if (statusFilter === "active" && !c.isActive) return false;
    if (statusFilter === "inactive" && c.isActive) return false;
    if (dateFilter && getLocalDateIso(c.createdAt) !== dateFilter) return false;
    if (!query) return true;
    return [c.uid, c.fullName, c.email].filter(Boolean).join(" ").toLowerCase().includes(query);
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    const tA = toDateSafe(a.createdAt)?.getTime() || 0;
    const tB = toDateSafe(b.createdAt)?.getTime() || 0;
    switch (sort) {
      case "oldest":
        return tA - tB;
      case "orders-desc":
        return b.totalOrders - a.totalOrders || tB - tA;
      case "spending-desc":
        return b.totalSpending - a.totalSpending || b.totalOrders - a.totalOrders;
      case "newest":
      default:
        return tB - tA;
    }
  });
  return sorted;
}
