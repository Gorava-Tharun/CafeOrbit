import { getFirebaseServices, isFirebaseConfigured } from "./firebase.js";
import { COLLECTIONS } from "./firestore-service.js";
import { getVerifiedSession } from "./auth-service.js";
import { triggerVerifiedEventNotification } from "./notification-service.js";
import { USER_ROLES } from "../utils/constants.js";
import {
  isPaymentMethodBrowserSupported,
  normalizePaymentRecord,
  validateRefundDraft,
} from "../utils/payment-validation.js";

/**
 * Payment gateway backend webhook / processing endpoint placeholder.
 * Left null until a real payment provider + Firebase Functions backend are approved.
 */
export const PAYMENT_GATEWAY_BACKEND_URL = null;

async function assertPaymentStaffSession() {
  const session = await getVerifiedSession(true);
  if (
    !session?.isVerified ||
    !session.hasVerifiedClaim ||
    (session.role !== USER_ROLES.SUPER_MASTER && session.role !== USER_ROLES.CASHIER)
  ) {
    const err = new Error(
      "Only authorized Cashier or Super Master accounts with verified custom claims can manage payments."
    );
    err.code = "cafeorbit/unauthorized-payment";
    throw err;
  }
  return session;
}

/**
 * Records a verified manual Cash payment for an unpaid bill or rejects unsupported
 * browser-only online/UPI/card confirmations.
 * Prevents duplicate payments using deterministic document ID `PAY-${orderId || billId}`.
 */
export async function recordAuthorizedPayment({ billId, method = "cash", transactionRef = "" }) {
  const session = await assertPaymentStaffSession();
  if (!isPaymentMethodBrowserSupported(method)) {
    const err = new Error(
      "UPI, Card, and Online payments must be confirmed by a trusted payment gateway backend. Only manual Cash recording is active."
    );
    err.code = "cafeorbit/gateway-required";
    throw err;
  }

  const { db, sdk } = await getFirebaseServices();
  const { doc, runTransaction, serverTimestamp } = sdk.firestore;
  const billRef = doc(db, COLLECTIONS.BILLS, billId);
  const actorName = session.profile?.fullName || session.user.email || session.role;
  let eventMeta = null;

  const paymentId = await runTransaction(db, async (tx) => {
    const billSnap = await tx.get(billRef);
    if (!billSnap.exists()) {
      const err = new Error("Bill document not found in Cloud Firestore.");
      err.code = "cafeorbit/bill-not-found";
      throw err;
    }

    const billData = billSnap.data() || {};
    if (String(billData.paymentStatus || "").toLowerCase() === "paid") {
      const err = new Error("This bill is already paid.");
      err.code = "cafeorbit/duplicate-payment";
      throw err;
    }

    const orderId = String(billData.orderId || "").trim();
    if (!orderId) {
      const err = new Error("Bill is missing its linked Order reference.");
      err.code = "cafeorbit/validation-error";
      throw err;
    }
    const resolvedPayId = `PAY-${orderId}`;
    const payRef = doc(db, COLLECTIONS.PAYMENTS, resolvedPayId);
    const existingPay = await tx.get(payRef);
    if (existingPay.exists() && String(existingPay.data()?.status || "") === "successful") {
      const err = new Error(`A successful payment (${resolvedPayId}) already exists for this order.`);
      err.code = "cafeorbit/duplicate-payment";
      throw err;
    }

    const amount = Math.max(0, Number(billData.finalPayableAmount) || 0);
    const cleanRef = String(transactionRef || `CASH-${resolvedPayId}`).trim();
    eventMeta = {
      paymentId: resolvedPayId,
      amount,
      customerId: billData.customerId || "",
    };

    tx.set(payRef, {
      paymentId: resolvedPayId,
      orderId,
      orderNumber: billData.orderNumber || orderId,
      billId,
      billNumber: billData.billNumber || billId,
      customerId: billData.customerId || "",
      customerName: billData.customerName || "Guest Customer",
      amount,
      refundedAmount: 0,
      refundHistory: [],
      method: "cash",
      status: "successful",
      transactionRef: cleanRef,
      recordedBy: actorName,
      recordedByUid: session.user.uid,
      recordedByRole: session.role,
      updatedByUid: session.user.uid,
      updatedByRole: session.role,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    tx.update(billRef, {
      paymentStatus: "paid",
      paymentMethod: "cash",
      updatedByUid: session.user.uid,
      updatedByRole: session.role,
      updatedAt: serverTimestamp(),
    });

    tx.update(doc(db, COLLECTIONS.ORDERS, orderId), {
      paymentStatus: "paid",
      paymentMethod: "cash",
      updatedByUid: session.user.uid,
      updatedByRole: session.role,
      updatedAt: serverTimestamp(),
    });

    return resolvedPayId;
  });

  if (eventMeta) {
    triggerVerifiedEventNotification("payment_confirmed", eventMeta).catch(() => {});
  }
  return paymentId;
}

/**
 * Records an authorized cash refund in Firestore `runTransaction`, ensuring
 * refund totals never exceed paid amounts and updating `bills` & `orders` consistently.
 */
export async function recordCashRefund(paymentId, input) {
  const session = await assertPaymentStaffSession();
  const { db, sdk } = await getFirebaseServices();
  const { doc, runTransaction, serverTimestamp } = sdk.firestore;
  const payRef = doc(db, COLLECTIONS.PAYMENTS, paymentId);
  const actorName = session.profile?.fullName || session.user.email || session.role;

  return runTransaction(db, async (tx) => {
    const paySnap = await tx.get(payRef);
    if (!paySnap.exists()) {
      const err = new Error("Payment record not found in Cloud Firestore.");
      err.code = "cafeorbit/not-found";
      throw err;
    }

    const rawPay = { id: paySnap.id, ...paySnap.data() };
    const check = validateRefundDraft(rawPay, input);
    if (!check.valid) {
      const err = new Error(Object.values(check.errors)[0] || "Invalid refund parameters.");
      err.code = "cafeorbit/validation-error";
      err.fieldErrors = check.errors;
      throw err;
    }

    const { sanitized } = check;
    const existingHistory = Array.isArray(rawPay.refundHistory) ? rawPay.refundHistory : [];
    const entry = {
      amount: sanitized.amount,
      reason: sanitized.reason,
      reference: sanitized.reference,
      recordedBy: actorName,
      recordedByUid: session.user.uid,
      recordedByRole: session.role,
      timestamp: new Date().toISOString(),
    };

    tx.update(payRef, {
      refundedAmount: sanitized.nextRefundedTotal,
      refundHistory: [...existingHistory, entry],
      status: sanitized.nextPaymentStatus,
      updatedByUid: session.user.uid,
      updatedByRole: session.role,
      updatedAt: serverTimestamp(),
    });

    if (sanitized.isFullRefund) {
      if (rawPay.billId) {
        tx.update(doc(db, COLLECTIONS.BILLS, rawPay.billId), {
          paymentStatus: "refunded",
          updatedByUid: session.user.uid,
          updatedByRole: session.role,
          updatedAt: serverTimestamp(),
        });
      }
      if (rawPay.orderId) {
        tx.update(doc(db, COLLECTIONS.ORDERS, rawPay.orderId), {
          paymentStatus: "refunded",
          updatedByUid: session.user.uid,
          updatedByRole: session.role,
          updatedAt: serverTimestamp(),
        });
      }
    }

    return entry;
  });
}

/**
 * Subscribes to live Firestore `payments` scoped strictly to role:
 * - Customer (`user`): own payments (`where("customerId", "==", uid)`)
 * - Cashier / Super Master: all payment records
 */
export async function subscribeToRolePayments({ role, uid, onUpdate, onError }) {
  if (!isFirebaseConfigured()) {
    onError?.({ code: "firebase/not-configured", message: "Firebase is not configured." });
    return () => {};
  }

  const { db, sdk } = await getFirebaseServices();
  const { collection, onSnapshot, query, where } = sdk.firestore;
  const isStaff = role === USER_ROLES.SUPER_MASTER || role === USER_ROLES.CASHIER;
  const sourceQuery = isStaff
    ? collection(db, COLLECTIONS.PAYMENTS)
    : query(collection(db, COLLECTIONS.PAYMENTS), where("customerId", "==", uid));

  return onSnapshot(
    sourceQuery,
    (snap) => {
      const payments = snap.docs.map((d) =>
        normalizePaymentRecord(
          { id: d.id, ...d.data() },
          { includeCustomerDetails: isStaff }
        )
      );
      onUpdate?.(payments);
    },
    (err) => {
      onError?.(err);
    }
  );
}
