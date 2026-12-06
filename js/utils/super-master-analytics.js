/**
 * Pure analytics, KPI aggregation, and table filtering helpers for the
 * CafeOrbit Super Master Dashboard. Computes metrics strictly from real
 * Firestore records—never generates synthetic or placeholder numbers.
 */

export const ORDER_STATUS_BUCKETS = Object.freeze([
  { key: "pending", label: "Pending", badgeClass: "badge-warning" },
  { key: "accepted", label: "Accepted", badgeClass: "badge-coffee" },
  { key: "preparing", label: "Preparing", badgeClass: "badge-gold" },
  { key: "ready", label: "Ready", badgeClass: "badge-coffee" },
  { key: "completed", label: "Completed", badgeClass: "badge-success" },
  { key: "cancelled", label: "Cancelled", badgeClass: "badge-error" },
]);

const STATUS_ALIASES = Object.freeze({
  pending: "pending",
  new: "pending",
  placed: "pending",
  queued: "pending",
  accepted: "accepted",
  confirmed: "accepted",
  preparing: "preparing",
  cooking: "preparing",
  in_progress: "preparing",
  ready: "ready",
  completed: "completed",
  delivered: "completed",
  served: "completed",
  settled: "completed",
  paid: "completed",
  cancelled: "cancelled",
  canceled: "cancelled",
  rejected: "cancelled",
});

/**
 * Converts Firestore Timestamp, Date, ISO string, or epoch number to Date|null.
 */
export function toDateSafe(value) {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value.toDate === "function") {
    const d = value.toDate();
    return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
  }
  if (typeof value === "object" && typeof value.seconds === "number") {
    const d = new Date(value.seconds * 1000);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value === "string" || typeof value === "number") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export function normalizeOrderStatus(rawStatus) {
  const key = String(rawStatus || "pending").trim().toLowerCase();
  return STATUS_ALIASES[key] || "pending";
}

export function extractOrderAmount(order) {
  const candidates = [
    order?.totalAmount,
    order?.grandTotal,
    order?.total,
    order?.amount,
    order?.subtotal,
  ];
  for (const val of candidates) {
    const num = Number(val);
    if (Number.isFinite(num) && num >= 0) return num;
  }
  if (Array.isArray(order?.items)) {
    return order.items.reduce((sum, item) => {
      const price = Number(item?.price ?? item?.unitPrice ?? 0);
      const qty = Number(item?.quantity ?? item?.qty ?? 1);
      if (Number.isFinite(price) && Number.isFinite(qty)) {
        return sum + Math.max(0, price) * Math.max(0, qty);
      }
      return sum;
    }, 0);
  }
  return 0;
}

export function formatINR(amount) {
  const safe = Number.isFinite(Number(amount)) ? Number(amount) : 0;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: safe % 1 === 0 ? 0 : 2,
  }).format(safe);
}

/**
 * Computes the 6 Super Master overview KPIs from real Firestore collections.
 */
export function computeOverviewMetrics(collectionsData) {
  const orders = collectionsData.orders?.items || [];
  const bills = collectionsData.bills?.items || [];
  const users = collectionsData.users?.items || [];
  const employees = collectionsData.employees?.items || [];

  const nonCancelledOrders = orders.filter((o) => normalizeOrderStatus(o.status) !== "cancelled");
  const completedOrders = orders.filter((o) => normalizeOrderStatus(o.status) === "completed");
  const pendingOrders = orders.filter((o) => {
    const status = normalizeOrderStatus(o.status);
    return status === "pending" || status === "accepted" || status === "preparing" || status === "ready";
  });

  // Prefer settled/paid bills when recorded; otherwise derive from non-cancelled orders
  const settledBillsTotal = bills.reduce((sum, bill) => {
    const status = String(bill?.status || "paid").toLowerCase();
    if (status === "cancelled" || status === "void") return sum;
    return sum + extractOrderAmount(bill);
  }, 0);
  const ordersSalesTotal = nonCancelledOrders.reduce((sum, o) => sum + extractOrderAmount(o), 0);
  const totalSales = bills.length > 0 ? settledBillsTotal : ordersSalesTotal;

  const customers = users.filter((u) => !u?.role || u.role === "user");

  return {
    totalSales,
    totalOrders: orders.length,
    totalCustomers: customers.length,
    totalEmployees: employees.length,
    pendingOrders: pendingOrders.length,
    completedOrders: completedOrders.length,
    salesSourceLabel: bills.length > 0 ? `${bills.length} bill records` : `${nonCancelledOrders.length} active orders`,
  };
}

function getIsoDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Computes the 5 real-data analytics datasets from Firestore orders.
 */
export function computeSalesAnalytics(orders = [], referenceDate = new Date()) {
  const validOrders = orders.filter((o) => normalizeOrderStatus(o.status) !== "cancelled");
  const datedOrders = validOrders
    .map((order) => ({
      order,
      date: toDateSafe(order.createdAt || order.orderedAt || order.updatedAt),
      amount: extractOrderAmount(order),
    }))
    .filter((entry) => entry.date !== null);

  // 1. Daily Sales (last 7 days)
  const dayBuckets = [];
  const dayMap = new Map();
  for (let offset = 6; offset >= 0; offset -= 1) {
    const d = new Date(referenceDate);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - offset);
    const key = getIsoDateKey(d);
    const bucket = {
      key,
      label: d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric" }),
      value: 0,
      count: 0,
    };
    dayBuckets.push(bucket);
    dayMap.set(key, bucket);
  }
  for (const entry of datedOrders) {
    const key = getIsoDateKey(entry.date);
    const bucket = dayMap.get(key);
    if (bucket) {
      bucket.value += entry.amount;
      bucket.count += 1;
    }
  }

  // 2. Weekly Sales (last 4 rolling 7-day weeks)
  const todayEnd = new Date(referenceDate);
  todayEnd.setHours(23, 59, 59, 999);
  const weekBuckets = [];
  for (let w = 3; w >= 0; w -= 1) {
    const end = new Date(todayEnd);
    end.setDate(end.getDate() - w * 7);
    const start = new Date(end);
    start.setDate(start.getDate() - 6);
    start.setHours(0, 0, 0, 0);
    weekBuckets.push({
      key: `W${4 - w}`,
      label: start.toLocaleDateString("en-IN", { day: "numeric", month: "short" }),
      startMs: start.getTime(),
      endMs: end.getTime(),
      value: 0,
      count: 0,
    });
  }
  for (const entry of datedOrders) {
    const ms = entry.date.getTime();
    const bucket = weekBuckets.find((b) => ms >= b.startMs && ms <= b.endMs);
    if (bucket) {
      bucket.value += entry.amount;
      bucket.count += 1;
    }
  }

  // 3. Monthly Sales (last 6 calendar months)
  const monthBuckets = [];
  const monthMap = new Map();
  for (let mOffset = 5; mOffset >= 0; mOffset -= 1) {
    const d = new Date(referenceDate.getFullYear(), referenceDate.getMonth() - mOffset, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const bucket = {
      key,
      label: d.toLocaleDateString("en-IN", { month: "short", year: "2-digit" }),
      value: 0,
      count: 0,
    };
    monthBuckets.push(bucket);
    monthMap.set(key, bucket);
  }
  for (const entry of datedOrders) {
    const key = `${entry.date.getFullYear()}-${String(entry.date.getMonth() + 1).padStart(2, "0")}`;
    const bucket = monthMap.get(key);
    if (bucket) {
      bucket.value += entry.amount;
      bucket.count += 1;
    }
  }

  // 4. Order Status Distribution (all orders including cancelled)
  const statusCounts = new Map(ORDER_STATUS_BUCKETS.map((b) => [b.key, 0]));
  for (const order of orders) {
    const status = normalizeOrderStatus(order.status);
    statusCounts.set(status, (statusCounts.get(status) || 0) + 1);
  }
  const statusDistribution = ORDER_STATUS_BUCKETS.map((bucket) => ({
    ...bucket,
    count: statusCounts.get(bucket.key) || 0,
  }));

  // 5. Best-Selling Menu Items (top 6 by quantity sold)
  const itemStats = new Map();
  for (const order of validOrders) {
    if (!Array.isArray(order.items)) continue;
    for (const item of order.items) {
      const name = String(item?.name || item?.title || "").trim();
      if (!name) continue;
      const qty = Math.max(1, Number(item?.quantity ?? item?.qty ?? 1) || 1);
      const price = Math.max(0, Number(item?.price ?? item?.unitPrice ?? 0) || 0);
      const existing = itemStats.get(name) || { name, quantity: 0, revenue: 0 };
      existing.quantity += qty;
      existing.revenue += price * qty;
      itemStats.set(name, existing);
    }
  }
  const bestSellingItems = [...itemStats.values()]
    .sort((a, b) => b.quantity - a.quantity || b.revenue - a.revenue)
    .slice(0, 6);

  return {
    dailySales: {
      points: dayBuckets,
      hasData: dayBuckets.some((b) => b.count > 0),
    },
    weeklySales: {
      points: weekBuckets,
      hasData: weekBuckets.some((b) => b.count > 0),
    },
    monthlySales: {
      points: monthBuckets,
      hasData: monthBuckets.some((b) => b.count > 0),
    },
    statusDistribution: {
      segments: statusDistribution,
      total: orders.length,
      hasData: orders.length > 0,
    },
    bestSellingItems: {
      items: bestSellingItems,
      hasData: bestSellingItems.length > 0,
    },
  };
}

/**
 * Filters and sorts order records for the Recent Orders & Orders tables.
 */
export function filterAndSortOrders(
  orders = [],
  { search = "", status = "all", sort = "newest" } = {}
) {
  const query = String(search || "").trim().toLowerCase();
  const normalizedFilter = String(status || "all").toLowerCase();

  const filtered = orders.filter((order) => {
    const orderStatus = normalizeOrderStatus(order.status);
    if (normalizedFilter !== "all" && orderStatus !== normalizedFilter) {
      return false;
    }
    if (!query) return true;

    const itemNames = Array.isArray(order.items)
      ? order.items.map((i) => i?.name || i?.title || "").join(" ")
      : "";
    const haystack = [
      order.id,
      order.orderNumber,
      order.customerName,
      order.customerEmail,
      order.tableNumber,
      orderStatus,
      itemNames,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    return haystack.includes(query);
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    const timeA = toDateSafe(a.createdAt || a.orderedAt || a.updatedAt)?.getTime() || 0;
    const timeB = toDateSafe(b.createdAt || b.orderedAt || b.updatedAt)?.getTime() || 0;
    const amtA = extractOrderAmount(a);
    const amtB = extractOrderAmount(b);

    switch (sort) {
      case "oldest":
        return timeA - timeB;
      case "amount-desc":
        return amtB - amtA;
      case "amount-asc":
        return amtA - amtB;
      case "newest":
      default:
        return timeB - timeA;
    }
  });

  return sorted;
}
