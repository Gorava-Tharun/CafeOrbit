import { USER_ROLES } from "./constants.js";
import {
  ALLOWED_ORDER_TRANSITIONS,
  ROLE_PERMITTED_ORDER_TARGETS,
  canTransitionOrderStatus,
  validateOrderStatusValue,
} from "./order-validation.js";
import { normalizeOrderStatus, toDateSafe } from "./super-master-analytics.js";

export const KOT_ACTIVE_STATUSES = Object.freeze(["pending", "accepted", "preparing", "ready"]);
export const KOT_URGENT_THRESHOLD_MINUTES = 15;
export const KOT_MAX_ITEM_QUANTITY = 50;

/**
 * Validates all line items on a Kitchen Order Ticket (KOT).
 */
export function validateKotItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return {
      valid: false,
      error: "KOT order must contain at least one menu item.",
      normalizedItems: [],
    };
  }

  const normalizedItems = [];
  for (let i = 0; i < items.length; i += 1) {
    const raw = items[i];
    if (!raw || typeof raw !== "object") {
      return {
        valid: false,
        error: `KOT item at position ${i + 1} is malformed.`,
        normalizedItems: [],
      };
    }

    const name = String(raw.name || raw.title || "").trim();
    const itemId = String(raw.itemId || raw.id || "").trim();
    const qty = Number(raw.quantity ?? raw.qty);

    if (!name && !itemId) {
      return {
        valid: false,
        error: `KOT item at position ${i + 1} is missing an item name or ID.`,
        normalizedItems: [],
      };
    }

    if (!Number.isInteger(qty) || qty <= 0 || qty > KOT_MAX_ITEM_QUANTITY) {
      return {
        valid: false,
        error: `KOT item "${name || itemId}" has invalid quantity (${raw.quantity ?? raw.qty}).`,
        normalizedItems: [],
      };
    }

    normalizedItems.push({
      itemId: itemId || name,
      name: name || itemId,
      quantity: qty,
    });
  }

  return {
    valid: true,
    error: "",
    normalizedItems,
  };
}

/**
 * Validates an incoming order record for safe Kitchen Display rendering and transitions.
 */
export function validateKotTicket(order) {
  const errors = [];
  if (!order || typeof order !== "object") {
    return {
      valid: false,
      errors: ["Order payload is missing."],
      itemsCheck: { valid: false, error: "Order payload is missing.", normalizedItems: [] },
    };
  }

  const orderId = String(order.id || order.orderId || "").trim();
  const orderNumber = String(order.orderNumber || "").trim();
  if (!orderId) errors.push("Order ID is missing.");
  if (!orderNumber) errors.push("Order number is missing.");

  const rawStatus = String(order.status ?? order.orderStatus ?? "").trim().toLowerCase();
  if (!rawStatus || !validateOrderStatusValue(rawStatus)) {
    errors.push(`Unsupported order status "${order.status ?? order.orderStatus ?? ""}".`);
  }

  const itemsCheck = validateKotItems(order.items);
  if (!itemsCheck.valid) {
    errors.push(itemsCheck.error);
  }

  return {
    valid: errors.length === 0,
    errors,
    itemsCheck,
  };
}

/**
 * Verifies whether the signed-in session is authorized to mutate Kitchen Display tickets.
 */
export function canSessionUpdateKot(session) {
  if (!session?.isVerified || !session.hasVerifiedClaim) {
    return {
      allowed: false,
      code: "cafeorbit/unauthorized-role",
      error: "Verified staff authentication with custom claims is required.",
    };
  }
  if (session.profile?.isActive === false || session.employeeAuthorized === false) {
    return {
      allowed: false,
      code: "cafeorbit/account-disabled",
      error: session.accessDeniedMessage || "This staff account is inactive or unauthorized.",
    };
  }
  if (session.role !== USER_ROLES.CHEF && session.role !== USER_ROLES.SUPER_MASTER) {
    return {
      allowed: false,
      code: "cafeorbit/unauthorized-role",
      error: "Only active Chef or Super Master accounts can update kitchen order status.",
    };
  }
  return { allowed: true, code: "", error: "" };
}

/**
 * Validates a KOT status transition, blocking unauthorized actors, backward/skip jumps,
 * terminal-state mutations, stale snapshots, and duplicate same-status updates.
 */
export function validateKotTransition({
  order,
  nextStatus,
  actorRole,
  expectedCurrentStatus = "",
} = {}) {
  if (!order || typeof order !== "object") {
    return {
      valid: false,
      code: "cafeorbit/not-found",
      error: "Order record not found for KOT transition.",
    };
  }

  const currentStatus = normalizeOrderStatus(order.orderStatus || order.status);
  const targetStatus = String(nextStatus || "").trim().toLowerCase();

  if (!validateOrderStatusValue(targetStatus)) {
    return {
      valid: false,
      code: "cafeorbit/validation-error",
      error: `Invalid target KOT status "${nextStatus}".`,
    };
  }

  if (expectedCurrentStatus) {
    const cleanExpected = normalizeOrderStatus(expectedCurrentStatus);
    if (currentStatus !== cleanExpected) {
      return {
        valid: false,
        code: "cafeorbit/stale-kot-status",
        error: `Order ${order.orderNumber || order.id || ""} already changed from "${cleanExpected}" to "${currentStatus}".`,
      };
    }
  }

  if (currentStatus === targetStatus) {
    return {
      valid: false,
      code: "cafeorbit/duplicate-kot-update",
      error: `Order ${order.orderNumber || order.id || ""} is already marked "${targetStatus}".`,
    };
  }

  const allowedRoleTargets = ROLE_PERMITTED_ORDER_TARGETS[actorRole] || [];
  if (!allowedRoleTargets.includes(targetStatus)) {
    return {
      valid: false,
      code: "cafeorbit/unauthorized-transition",
      error: `Role "${actorRole || "unknown"}" is not authorized to set kitchen status "${targetStatus}".`,
    };
  }

  if (!canTransitionOrderStatus(currentStatus, targetStatus, actorRole)) {
    const validNext = ALLOWED_ORDER_TRANSITIONS[currentStatus] || [];
    return {
      valid: false,
      code: "cafeorbit/invalid-transition",
      error: validNext.length
        ? `Invalid KOT transition (${currentStatus} -> ${targetStatus}). Allowed next: ${validNext.join(", ")}.`
        : `Order is already in terminal state "${currentStatus}" and cannot be updated.`,
    };
  }

  return {
    valid: true,
    code: "",
    error: "",
    currentStatus,
    nextStatus: targetStatus,
  };
}

/**
 * Resolves the primary kitchen workflow button spec for a ticket based on its
 * current status (`pending -> accepted -> preparing -> ready`).
 */
export function resolveKotActionSpec(orderStatus, actorRole = USER_ROLES.CHEF) {
  const normalized = normalizeOrderStatus(orderStatus);
  const specMap = {
    pending: {
      label: "Accept Order",
      nextStatus: "accepted",
      toastTitle: "Order Accepted",
      note: "Chef accepted incoming ticket",
      btnClass: "btn-secondary",
    },
    accepted: {
      label: "Start Preparing",
      nextStatus: "preparing",
      toastTitle: "Ticket Preparing",
      note: "Chef started preparation",
      btnClass: "btn-primary",
    },
    preparing: {
      label: "Mark Ready",
      nextStatus: "ready",
      toastTitle: "Order Ready",
      note: "Marked ready at kitchen pass",
      btnClass: "btn-primary",
    },
  };

  const candidate = specMap[normalized] || null;
  if (!candidate) return null;
  if (!canTransitionOrderStatus(normalized, candidate.nextStatus, actorRole)) {
    return null;
  }
  return candidate;
}

/**
 * Formats elapsed prep time cleanly and flags urgent tickets (`>= 15m`).
 */
export function formatKotElapsedTimer(createdAt, nowMs = Date.now()) {
  const start = toDateSafe(createdAt);
  if (!start) return { text: "0m", urgent: false, ms: 0, diffMins: 0 };
  const diffMins = Math.max(0, Math.floor((nowMs - start.getTime()) / 60000));
  const text =
    diffMins < 1
      ? "<1m"
      : diffMins < 60
        ? `${diffMins}m`
        : `${Math.floor(diffMins / 60)}h ${diffMins % 60}m`;
  return {
    text,
    urgent: diffMins >= KOT_URGENT_THRESHOLD_MINUTES,
    ms: start.getTime(),
    diffMins,
  };
}

/**
 * Groups normalized orders into KDS lanes and completed kitchen history.
 */
export function partitionKotBoardOrders(orders = []) {
  const sortedNewest = [...orders].sort(
    (a, b) => (toDateSafe(b.createdAt)?.getTime() || 0) - (toDateSafe(a.createdAt)?.getTime() || 0)
  );
  return {
    incoming: sortedNewest.filter(
      (o) => normalizeOrderStatus(o.orderStatus || o.status) === "pending" ||
             normalizeOrderStatus(o.orderStatus || o.status) === "accepted"
    ),
    preparing: sortedNewest.filter(
      (o) => normalizeOrderStatus(o.orderStatus || o.status) === "preparing"
    ),
    ready: sortedNewest.filter(
      (o) => normalizeOrderStatus(o.orderStatus || o.status) === "ready"
    ),
    history: sortedNewest.filter((o) => {
      const st = normalizeOrderStatus(o.orderStatus || o.status);
      return st === "completed" || st === "cancelled";
    }),
  };
}
