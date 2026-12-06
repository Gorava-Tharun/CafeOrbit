import { USER_ROLES } from "./constants.js";
import { toDateSafe } from "./super-master-analytics.js";

export const NOTIFICATION_CATEGORIES = Object.freeze([
  "General Announcements",
  "Offers and Promotions",
  "Order Updates",
  "Payment Updates",
  "Inventory Alerts",
  "Employee Announcements",
  "System Alerts",
]);

export const RECIPIENT_TYPE_OPTIONS = Object.freeze([
  { key: "all_customers", label: "All Customers", targetRole: "all_customers" },
  { key: "all_employees", label: "All Employees", targetRole: "all_employees" },
  { key: "chef", label: "Chefs Only", targetRole: USER_ROLES.CHEF },
  { key: "cashier", label: "Cashiers Only", targetRole: USER_ROLES.CASHIER },
  { key: "specific_user", label: "Specific Customer or Employee", targetRole: null },
]);

export const EVENT_NOTIFICATION_TYPES = Object.freeze([
  "order_placed",
  "order_accepted",
  "order_preparing",
  "order_ready",
  "order_completed",
  "payment_confirmed",
  "low_inventory",
]);

export function validateNotificationDraft(input, { knownRecipients = [] } = {}) {
  const errors = {};
  const title = String(input?.title || "").trim();
  const message = String(input?.message || "").trim();
  const recipientType = String(input?.recipientType || "").trim();
  const recipientId = String(input?.recipientId || "").trim();
  const category = String(input?.category || "").trim();

  if (title.length < 3) {
    errors.title = "Notification title is required (at least 3 characters).";
  }
  if (message.length < 5) {
    errors.message = "Notification message is required (at least 5 characters).";
  }

  const typeMeta = RECIPIENT_TYPE_OPTIONS.find((r) => r.key === recipientType);
  if (!typeMeta) {
    errors.recipientType = "Select a valid recipient group or individual.";
  }

  let resolvedRecipientLabel = typeMeta?.label || "";
  if (recipientType === "specific_user") {
    if (!recipientId) {
      errors.recipientId = "Select a specific customer or employee UID.";
    } else if (knownRecipients.length > 0) {
      const matched = knownRecipients.find((u) => (u.uid || u.id) === recipientId);
      if (!matched) {
        errors.recipientId = "Selected recipient does not match a known user or employee record.";
      } else {
        resolvedRecipientLabel = `${matched.fullName || matched.email} (${matched.role || "user"})`;
      }
    } else {
      resolvedRecipientLabel = recipientId;
    }
  }

  if (!NOTIFICATION_CATEGORIES.includes(category)) {
    errors.category = "Select a valid notification category.";
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    sanitized: {
      title,
      message,
      recipientType,
      targetRole: typeMeta?.targetRole || null,
      recipientId: recipientType === "specific_user" ? recipientId : null,
      recipientLabel: resolvedRecipientLabel,
      category,
    },
  };
}

/**
 * Checks whether a notification has been read by `uid` (supports both per-user
 * `isRead` and shared audience `readBy` UID arrays).
 */
export function isNotificationReadBy(notif, uid) {
  if (!notif) return false;
  if (notif.recipientId && notif.recipientId === uid) {
    return Boolean(notif.isRead) || (Array.isArray(notif.readBy) && notif.readBy.includes(uid));
  }
  if (Array.isArray(notif.readBy) && uid && notif.readBy.includes(uid)) {
    return true;
  }
  return Boolean(notif.isRead && !notif.targetRole);
}

export function normalizeNotificationRecord(docData, currentUid = null) {
  const id = String(docData?.notificationId || docData?.id || "");
  const readBy = Array.isArray(docData?.readBy) ? docData.readBy : [];
  const isRead = currentUid ? isNotificationReadBy(docData, currentUid) : Boolean(docData?.isRead);

  return {
    id,
    notificationId: id,
    title: String(docData?.title || "CafeOrbit Notification"),
    message: String(docData?.message || docData?.body || ""),
    recipientType: String(docData?.recipientType || (docData?.targetRole ? docData.targetRole : "specific_user")),
    targetRole: docData?.targetRole || null,
    recipientId: docData?.recipientId || null,
    recipientLabel: String(docData?.recipientLabel || docData?.targetRole || docData?.recipientId || "Audience"),
    category: String(docData?.category || "General Announcements"),
    deliveryStatus: String(docData?.deliveryStatus || "sent"),
    createdBy: String(docData?.createdBy || "Super Master"),
    isRead,
    readBy,
    createdAt: docData?.createdAt || null,
  };
}

/**
 * Checks whether `userContext` (`{ uid, role }`) is strictly permitted to see `notif`.
 */
export function isNotificationVisibleToUser(notif, { uid, role } = {}) {
  if (!uid) return false;
  if (role === USER_ROLES.SUPER_MASTER) return true;
  if (notif.recipientId && notif.recipientId === uid) return true;

  const isEmployee = role === USER_ROLES.CHEF || role === USER_ROLES.CASHIER;
  if (notif.targetRole === "all_customers" && role === USER_ROLES.USER) return true;
  if (notif.targetRole === "all_employees" && isEmployee) return true;
  if (notif.targetRole && notif.targetRole === role) return true;
  return false;
}

export function computeNotificationDashboardMetrics(rawNotifications = [], currentUid = null) {
  const list = rawNotifications.map((n) => normalizeNotificationRecord(n, currentUid));
  const sent = list.filter((n) => n.deliveryStatus === "sent" || n.deliveryStatus === "delivered");
  const unread = list.filter((n) => !n.isRead);

  return {
    totalNotifications: list.length,
    sentNotifications: sent.length,
    unreadNotifications: unread.length,
  };
}

/**
 * Deterministic event notification builder preventing duplicate records on retry.
 */
export function buildEventNotificationSpec(eventType, entity = {}) {
  const entityId = String(entity.orderId || entity.paymentId || entity.itemId || entity.id || "evt");
  const cleanId = `EVT-${eventType}-${entityId}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);

  switch (eventType) {
    case "order_placed":
      return {
        notificationId: cleanId,
        title: `New Order ${entity.orderNumber || entityId}`,
        message: `${entity.customerName || "Customer"} placed a new order.`,
        recipientType: "cashier",
        targetRole: USER_ROLES.CASHIER,
        recipientId: null,
        category: "Order Updates",
      };
    case "order_accepted":
      return {
        notificationId: cleanId,
        title: `Order Accepted: ${entity.orderNumber || entityId}`,
        message: "Order accepted and queued for kitchen preparation.",
        recipientType: "chef",
        targetRole: USER_ROLES.CHEF,
        recipientId: null,
        category: "Order Updates",
      };
    case "order_preparing":
      return {
        notificationId: cleanId,
        title: `Order Preparing: ${entity.orderNumber || entityId}`,
        message: "Our kitchen has started preparing your order.",
        recipientType: "specific_user",
        targetRole: null,
        recipientId: entity.customerId || null,
        category: "Order Updates",
      };
    case "order_ready":
      return {
        notificationId: cleanId,
        title: `Order Ready: ${entity.orderNumber || entityId}`,
        message: "Your order is ready for pickup at the counter.",
        recipientType: "specific_user",
        targetRole: null,
        recipientId: entity.customerId || null,
        category: "Order Updates",
      };
    case "order_completed":
      return {
        notificationId: cleanId,
        title: `Order Completed: ${entity.orderNumber || entityId}`,
        message: "Thank you! Your CafeOrbit order is completed.",
        recipientType: "specific_user",
        targetRole: null,
        recipientId: entity.customerId || null,
        category: "Order Updates",
      };
    case "payment_confirmed":
      return {
        notificationId: cleanId,
        title: `Payment Confirmed: ${entity.paymentId || entityId}`,
        message: `Payment of ₹${entity.amount ?? 0} confirmed.`,
        recipientType: "specific_user",
        targetRole: null,
        recipientId: entity.customerId || null,
        category: "Payment Updates",
      };
    case "low_inventory":
      return {
        notificationId: cleanId,
        title: `Low Stock Alert: ${entity.name || entityId}`,
        message: `Stock is at ${entity.currentQuantity ?? 0} ${entity.unit || ""} (min ${entity.minStockQuantity ?? 0}).`,
        recipientType: "specific_user",
        targetRole: USER_ROLES.SUPER_MASTER,
        recipientId: null,
        category: "Inventory Alerts",
      };
    default:
      return null;
  }
}

export function filterNotifications(rawNotifications = [], { currentUid = null, category = "all", unreadOnly = false } = {}) {
  const normalized = rawNotifications.map((n) => normalizeNotificationRecord(n, currentUid));
  return normalized
    .filter((n) => {
      if (category !== "all" && n.category !== category) return false;
      if (unreadOnly && n.isRead) return false;
      return true;
    })
    .sort((a, b) => (toDateSafe(b.createdAt)?.getTime() || 0) - (toDateSafe(a.createdAt)?.getTime() || 0));
}
