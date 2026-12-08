import { getFirebaseServices, isFirebaseConfigured } from "./firebase.js";
import { COLLECTIONS } from "./firestore-service.js";
import { getVerifiedSession } from "./auth-service.js";
import { USER_ROLES } from "../utils/constants.js";
import {
  computeBillBreakdownFromOrder,
  normalizeBillRecord,
} from "../utils/billing-validation.js";
import { recordAuthorizedPayment } from "./payment-service.js";

/**
 * Trusted backend endpoint placeholder for verified online payment gateway / server billing.
 * Left null until Cloud Functions are approved and deployed.
 */
export const BILLING_BACKEND_URL = null;

async function assertBillingStaffSession() {
  const session = await getVerifiedSession(true);
  if (
    !session?.isVerified ||
    !session.hasVerifiedClaim ||
    (session.role !== USER_ROLES.SUPER_MASTER && session.role !== USER_ROLES.CASHIER)
  ) {
    const err = new Error(
      "Only authorized Cashier or Super Master accounts with verified custom claims can manage bills."
    );
    err.code = "cafeorbit/unauthorized-billing";
    throw err;
  }
  return session;
}

/**
 * Generates an authoritative bill document (`bills/BILL-${orderId}`) from an
 * existing Firestore order inside `runTransaction`, preventing duplicate bills
 * for the same order and never accepting arbitrary browser totals.
 */
export async function generateBillFromOrder(
  orderId,
  { paymentMethod = "unpaid", markCashPaid = false } = {}
) {
  const session = await assertBillingStaffSession();
  if (!orderId) {
    const err = new Error("Select a valid order before generating a bill.");
    err.code = "cafeorbit/validation-error";
    throw err;
  }

  // Never mark online payments as paid solely from unverified browser input
  const requestedMethod = String(paymentMethod || "unpaid").toLowerCase();
  const isCashSettlement = Boolean(markCashPaid && requestedMethod === "cash");

  const { db, sdk } = await getFirebaseServices();
  const {
    collection,
    doc,
    getDoc,
    getDocs,
    runTransaction,
    serverTimestamp,
  } = sdk.firestore;

  let cafeSettings = {};
  try {
    const defaultSnap = await getDoc(doc(db, COLLECTIONS.CAFE_SETTINGS, "default"));
    if (defaultSnap.exists()) {
      cafeSettings = defaultSnap.data() || {};
    } else {
      const settingsSnap = await getDocs(collection(db, COLLECTIONS.CAFE_SETTINGS));
      const fallbackDoc = settingsSnap.docs.find((d) => d.id !== "public") || settingsSnap.docs[0];
      if (fallbackDoc) {
        cafeSettings = fallbackDoc.data() || {};
      }
    }
  } catch {
    // Non-owner reads without published rule access fall back safely without breaking checkout/billing
    cafeSettings = {};
  }

  const cleanOrderId = String(orderId).trim();
  const billId = `BILL-${cleanOrderId}`;
  const orderRef = doc(db, COLLECTIONS.ORDERS, cleanOrderId);
  const billRef = doc(db, COLLECTIONS.BILLS, billId);
  const actorName = session.profile?.fullName || session.user.email || session.role;

  return runTransaction(db, async (tx) => {
    const [orderSnap, existingBillSnap] = await Promise.all([
      tx.get(orderRef),
      tx.get(billRef),
    ]);

    if (!orderSnap.exists()) {
      const err = new Error("Selected order was not found in Cloud Firestore.");
      err.code = "cafeorbit/order-not-found";
      throw err;
    }

    if (existingBillSnap.exists()) {
      const err = new Error(`A bill (${billId}) already exists for this order.`);
      err.code = "cafeorbit/duplicate-bill";
      throw err;
    }

    const orderRaw = { id: orderSnap.id, ...orderSnap.data() };
    const breakdown = computeBillBreakdownFromOrder(orderRaw, cafeSettings);
    const { order } = breakdown;
    if (order.orderStatus === "cancelled") {
      const err = new Error("Cannot generate a bill for a cancelled order.");
      err.code = "cafeorbit/cancelled-order";
      throw err;
    }

    // Bind Bill figures to the order's validated subtotal, discount, tax, and total
    // when those authorized fields exist on the order document.
    const hasValidatedOrderPricing =
      Number.isFinite(Number(orderRaw.subtotal)) &&
      Number.isFinite(Number(orderRaw.discountAmount)) &&
      Number.isFinite(Number(orderRaw.taxAmount)) &&
      Number.isFinite(Number(orderRaw.totalAmount)) &&
      Math.abs(
        Number(orderRaw.totalAmount) -
          (Number(orderRaw.subtotal) - Number(orderRaw.discountAmount) + Number(orderRaw.taxAmount))
      ) <= 0.02;

    const billSubtotal = hasValidatedOrderPricing ? Number(orderRaw.subtotal) : breakdown.subtotal;
    const billDiscount = hasValidatedOrderPricing ? Number(orderRaw.discountAmount) : breakdown.discountAmount;
    const billTax = hasValidatedOrderPricing ? Number(orderRaw.taxAmount) : breakdown.taxAmount;
    const billTotal = hasValidatedOrderPricing ? Number(orderRaw.totalAmount) : breakdown.finalPayableAmount;

    const paymentStatus = isCashSettlement ? "paid" : "pending";
    const storedMethod = isCashSettlement ? "cash" : "unpaid";

    const billRecord = {
      billId,
      billNumber: `INV-${order.orderNumber.replace(/^#/, "")}`,
      orderId: cleanOrderId,
      orderNumber: order.orderNumber,
      customerId: order.customerId,
      customerName: order.customerName,
      customerEmail: order.customerEmail,
      customerPhone: order.customerPhone === "Restricted" ? "" : order.customerPhone,
      cafeName: cafeSettings.cafeName || "CafeOrbit – Smart Cafe Management System",
      cafeLogoUrl: cafeSettings.logoURL || "",
      cafeAddress: cafeSettings.address || "CafeOrbit Flagship Storefront",
      cafePhone: cafeSettings.phone || "",
      cafeEmail: cafeSettings.email || "",
      cafeWebsite: cafeSettings.websiteUrl || "",
      cafeGst: cafeSettings.gstNumber || "",
      currencySymbol: breakdown.currencySymbol || cafeSettings.currencySymbol || "₹",
      taxName: breakdown.taxName || cafeSettings.taxName || "Tax",
      billFooterMessage: cafeSettings.billFooterMessage || "",
      items: order.items,
      subtotal: billSubtotal,
      discountAmount: billDiscount,
      taxRate: breakdown.taxRate,
      taxAmount: billTax,
      finalPayableAmount: billTotal,
      paymentStatus,
      paymentMethod: storedMethod,
      generatedBy: actorName,
      generatedByUid: session.user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    tx.set(billRef, billRecord);

    if (isCashSettlement) {
      const paymentId = `PAY-${cleanOrderId}`;
      const payRef = doc(db, COLLECTIONS.PAYMENTS, paymentId);
      tx.set(payRef, {
        paymentId,
        billId,
        billNumber: billRecord.billNumber,
        orderId: cleanOrderId,
        orderNumber: billRecord.orderNumber,
        customerId: order.customerId,
        customerName: order.customerName,
        amount: billTotal,
        refundedAmount: 0,
        refundHistory: [],
        method: "cash",
        status: "successful",
        transactionRef: `CASH-${paymentId}`,
        recordedBy: actorName,
        recordedByUid: session.user.uid,
        recordedByRole: session.role,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      tx.update(orderRef, {
        paymentStatus: "paid",
        paymentMethod: "cash",
        updatedByUid: session.user.uid,
        updatedByRole: session.role,
        updatedAt: serverTimestamp(),
      });
    }

    return normalizeBillRecord({ ...billRecord, createdAt: new Date() });
  });
}

/**
 * Records a verified counter cash settlement for an existing unpaid bill
 * by delegating to the unified Payment service transaction.
 */
export async function recordCashPaymentForBill(billId) {
  return recordAuthorizedPayment({ billId, method: "cash" });
}

/**
 * Subscribes to real-time Firestore bills scoped strictly by role:
 * - Customer (`user`): own bills (`where("customerId", "==", uid)`)
 * - Cashier / Super Master: all bills in `bills`
 */
export async function subscribeToRoleBills({ role, uid, onUpdate, onError }) {
  if (!isFirebaseConfigured()) {
    onError?.({ code: "firebase/not-configured", message: "Firebase is not configured." });
    return () => {};
  }

  const { db, sdk } = await getFirebaseServices();
  const { collection, onSnapshot, query, where } = sdk.firestore;
  const isBillingStaff = role === USER_ROLES.SUPER_MASTER || role === USER_ROLES.CASHIER;
  const sourceQuery = isBillingStaff
    ? collection(db, COLLECTIONS.BILLS)
    : query(collection(db, COLLECTIONS.BILLS), where("customerId", "==", uid));

  return onSnapshot(
    sourceQuery,
    (snap) => {
      const bills = snap.docs.map((d) => normalizeBillRecord({ id: d.id, ...d.data() }));
      onUpdate?.(bills);
    },
    (err) => {
      onError?.(err);
    }
  );
}
