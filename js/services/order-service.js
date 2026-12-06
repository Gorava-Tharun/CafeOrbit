import { getFirebaseServices, isFirebaseConfigured } from "./firebase.js";
import { COLLECTIONS } from "./firestore-service.js";
import { getVerifiedSession } from "./auth-service.js";
import { triggerVerifiedEventNotification } from "./notification-service.js";
import { loadPublicDisplaySettings } from "./cafe-settings-service.js";
import { evaluateCustomerOrderingAvailability } from "../utils/cafe-settings-validation.js";
import { USER_ROLES } from "../utils/constants.js";
import {
  effectiveItemPrice,
  normalizeCatalogItem,
} from "../utils/menu-validation.js";
import {
  canTransitionOrderStatus,
  normalizeOrderRecord,
  validateOrderStatusValue,
  validatePaymentStatusValue,
} from "../utils/order-validation.js";

/**
 * Optional trusted backend Cloud Function endpoint for server-side order pricing
 * & checkout verification. Left null until Cloud Functions are deployed.
 */
export const ORDER_CHECKOUT_BACKEND_URL = null;

async function assertStaffRole(allowedRoles) {
  const session = await getVerifiedSession(true);
  if (
    !session?.isVerified ||
    !session.hasVerifiedClaim ||
    !allowedRoles.includes(session.role)
  ) {
    const err = new Error(
      `Authorization denied. Required verified role: ${allowedRoles.join(" or ")}.`
    );
    err.code = "cafeorbit/unauthorized-role";
    throw err;
  }
  return session;
}

/**
 * Places a new customer order from verified live Firestore menu items.
 * Never trusts browser-submitted prices or totals; recalculates directly
 * from Cloud Firestore `menu` records and enforces initial `status: "pending"`.
 */
export async function placeCustomerOrderFromCart(
  cartEntries = [],
  { orderType = "Counter Pickup", notes = "", submissionToken = "" } = {}
) {
  if (!Array.isArray(cartEntries) || cartEntries.length === 0) {
    const err = new Error("Your cart is empty.");
    err.code = "cafeorbit/empty-cart";
    throw err;
  }

  const session = await getVerifiedSession(true);
  if (!session?.isVerified || !session.user) {
    const err = new Error("Please sign in with your CafeOrbit account before placing an order.");
    err.code = "cafeorbit/auth-required";
    throw err;
  }

  const { db, sdk } = await getFirebaseServices();
  const {
    collection,
    doc,
    getDocs,
    runTransaction,
    serverTimestamp,
  } = sdk.firestore;

  // Read live authoritative catalog prices directly from Cloud Firestore `menu`
  const menuSnap = await getDocs(collection(db, COLLECTIONS.MENU));
  const liveMenuMap = new Map();
  menuSnap.docs.forEach((d) => {
    const normalized = normalizeCatalogItem({ id: d.id, ...d.data() });
    if (normalized.isAvailable && !normalized.isArchived) {
      liveMenuMap.set(d.id, normalized);
    }
  });

  const authoritativeItems = [];
  for (const entry of cartEntries) {
    const product = liveMenuMap.get(entry?.id);
    const qty = Number(entry?.qty);
    if (!product || !Number.isInteger(qty) || qty <= 0) {
      const err = new Error(
        `One or more items in your cart are unavailable or missing in Cloud Firestore.`
      );
      err.code = "cafeorbit/unavailable-cart-item";
      throw err;
    }
    const unitPrice = effectiveItemPrice(product);
    authoritativeItems.push({
      itemId: product.itemId,
      name: product.name,
      quantity: qty,
      unitPrice,
      lineTotal: Number((unitPrice * qty).toFixed(2)),
    });
  }

  const subtotal = Number(
    authoritativeItems.reduce((sum, i) => sum + i.lineTotal, 0).toFixed(2)
  );

  // Enforce saved Cafe Order Settings (`orderingEnabled`, `acceptingOrders`, open hours, `minOrderAmount`)
  const publicSettings = await loadPublicDisplaySettings();
  const orderingAvailability = evaluateCustomerOrderingAvailability(publicSettings, subtotal);
  if (!orderingAvailability.canOrder) {
    const err = new Error(orderingAvailability.message || "Ordering is currently unavailable.");
    err.code = `cafeorbit/${orderingAvailability.reasonCode}`;
    throw err;
  }

  const taxAmount = 0;
  const discountAmount = 0;
  const totalAmount = Number((subtotal + taxAmount - discountAmount).toFixed(2));

  // Idempotent order ID prevents duplicate order writes if the user double-clicks
  const cleanToken = String(submissionToken || `${Date.now()}`).replace(/[^A-Za-z0-9_-]/g, "");
  const orderId = `ord-${session.user.uid.slice(0, 6)}-${cleanToken}`.slice(0, 48);
  const orderNumber = `ORD-${cleanToken.slice(-6).toUpperCase()}`;
  const orderRef = doc(db, COLLECTIONS.ORDERS, orderId);

  const customerName =
    session.profile?.fullName || session.user.displayName || session.user.email || "CafeOrbit Guest";
  const customerPhone = session.profile?.phone || "";
  const nowIso = new Date().toISOString();

  await runTransaction(db, async (tx) => {
    const existing = await tx.get(orderRef);
    if (existing.exists()) {
      const err = new Error("This order submission was already recorded.");
      err.code = "cafeorbit/duplicate-order";
      throw err;
    }

    tx.set(orderRef, {
      orderId,
      orderNumber,
      customerId: session.user.uid,
      customerName,
      customerEmail: session.user.email || "",
      customerPhone,
      items: authoritativeItems,
      subtotal,
      taxAmount,
      discountAmount,
      totalAmount,
      status: "pending",
      paymentStatus: "pending",
      orderType: String(orderType || "Counter Pickup").trim(),
      notes: String(notes || "").trim(),
      timeline: [
        {
          status: "pending",
          actor: customerName,
          actorRole: USER_ROLES.USER,
          timestamp: nowIso,
          note: "Customer placed order from live menu",
        },
      ],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });

  return {
    orderId,
    orderNumber,
    totalAmount,
    items: authoritativeItems,
    serverValidated: Boolean(ORDER_CHECKOUT_BACKEND_URL),
  };
}

/**
 * Transitions an order status inside a Firestore `runTransaction` while
 * validating permitted role transitions and recording audit timeline history.
 */
export async function updateOrderStatusRecord(orderId, nextStatus, { note = "" } = {}) {
  const session = await assertStaffRole([
    USER_ROLES.SUPER_MASTER,
    USER_ROLES.CHEF,
    USER_ROLES.CASHIER,
  ]);

  const normalizedNext = String(nextStatus || "").trim().toLowerCase();
  if (!validateOrderStatusValue(normalizedNext)) {
    const err = new Error(`Invalid order status: ${nextStatus}`);
    err.code = "cafeorbit/validation-error";
    throw err;
  }

  const { db, sdk } = await getFirebaseServices();
  const { doc, runTransaction, serverTimestamp } = sdk.firestore;
  const orderRef = doc(db, COLLECTIONS.ORDERS, orderId);
  const actorName = session.profile?.fullName || session.user.email || session.role;
  let eventMeta = null;

  const patch = await runTransaction(db, async (tx) => {
    const snap = await tx.get(orderRef);
    if (!snap.exists()) {
      const err = new Error("Order document not found in Firestore.");
      err.code = "cafeorbit/not-found";
      throw err;
    }

    const current = { id: snap.id, ...snap.data() };
    if (!canTransitionOrderStatus(current.status, normalizedNext, session.role)) {
      const err = new Error(
        `Invalid status transition (${current.status} → ${normalizedNext}) for role ${session.role}.`
      );
      err.code = "cafeorbit/invalid-transition";
      throw err;
    }

    eventMeta = {
      orderId,
      orderNumber: current.orderNumber || orderId,
      customerId: current.customerId || "",
    };

    const existingTimeline = Array.isArray(current.timeline) ? current.timeline : [];
    const nextEntry = {
      status: normalizedNext,
      actor: actorName,
      actorRole: session.role,
      timestamp: new Date().toISOString(),
      note: String(note || "").trim() || `Updated to ${normalizedNext}`,
    };

    const nextPatch = {
      status: normalizedNext,
      statusNote: nextEntry.note,
      updatedByUid: session.user.uid,
      updatedBy: actorName,
      updatedByRole: session.role,
      timeline: [...existingTimeline, nextEntry],
      updatedAt: serverTimestamp(),
    };
    if (normalizedNext === "completed") nextPatch.completedAt = serverTimestamp();
    if (normalizedNext === "cancelled") nextPatch.cancelledAt = serverTimestamp();

    tx.update(orderRef, nextPatch);
    return nextPatch;
  });

  const eventMap = {
    accepted: "order_accepted",
    preparing: "order_preparing",
    ready: "order_ready",
    completed: "order_completed",
  };
  if (eventMap[normalizedNext] && eventMeta) {
    triggerVerifiedEventNotification(eventMap[normalizedNext], eventMeta).catch(() => {});
  }
  return patch;
}

/**
 * Updates order payment status (`pending`, `paid`, `partial`, `failed`, `refunded`)
 * for authorized Cashier / Super Master accounts.
 */
export async function updateOrderPaymentStatusRecord(orderId, nextPaymentStatus) {
  const session = await assertStaffRole([USER_ROLES.SUPER_MASTER, USER_ROLES.CASHIER]);
  const normalized = String(nextPaymentStatus || "").trim().toLowerCase();
  if (!validatePaymentStatusValue(normalized)) {
    const err = new Error(`Invalid payment status: ${nextPaymentStatus}`);
    err.code = "cafeorbit/validation-error";
    throw err;
  }

  const { db, sdk } = await getFirebaseServices();
  const { doc, updateDoc, serverTimestamp } = sdk.firestore;
  await updateDoc(doc(db, COLLECTIONS.ORDERS, orderId), {
    paymentStatus: normalized,
    updatedByUid: session.user.uid,
    updatedAt: serverTimestamp(),
  });
}

/**
 * Subscribes to live Firestore orders scoped strictly to the authenticated role:
 * - Customer (`user`): own orders (`where("customerId", "==", uid)`)
 * - Staff (`super_master`, `chef`, `cashier`): live `orders` collection
 */
export async function subscribeToRoleOrders({ role, uid, onUpdate, onError }) {
  if (!isFirebaseConfigured()) {
    onError?.({ code: "firebase/not-configured", message: "Firebase is not configured." });
    return () => {};
  }

  const { db, sdk } = await getFirebaseServices();
  const { collection, onSnapshot, query, where } = sdk.firestore;

  const isStaff =
    role === USER_ROLES.SUPER_MASTER ||
    role === USER_ROLES.CHEF ||
    role === USER_ROLES.CASHIER;

  const sourceQuery = isStaff
    ? collection(db, COLLECTIONS.ORDERS)
    : query(collection(db, COLLECTIONS.ORDERS), where("customerId", "==", uid));

  return onSnapshot(
    sourceQuery,
    (snap) => {
      const normalized = snap.docs.map((d) =>
        normalizeOrderRecord(
          { id: d.id, ...d.data() },
          { includeCustomerPhone: isStaff }
        )
      );
      onUpdate?.(normalized);
    },
    (err) => {
      onError?.(err);
    }
  );
}
