import { getFirebaseServices, isFirebaseConfigured } from "./firebase.js";
import { COLLECTIONS } from "./firestore-service.js";
import { getVerifiedSession } from "./auth-service.js";
import { USER_ROLES } from "../utils/constants.js";
import {
  buildEventNotificationSpec,
  isNotificationVisibleToUser,
  normalizeNotificationRecord,
  validateNotificationDraft,
} from "../utils/notification-validation.js";

/**
 * Trusted Cloud Functions backend placeholder for cross-role event notifications
 * and optional Web Push / FCM dispatch. Left null until Cloud Functions are deployed.
 */
export const NOTIFICATION_EVENT_BACKEND_URL = null;

async function assertSuperMasterSession() {
  const session = await getVerifiedSession(true);
  if (
    !session?.isVerified ||
    !session.hasVerifiedClaim ||
    session.role !== USER_ROLES.SUPER_MASTER
  ) {
    const err = new Error(
      "Only an authenticated Super Master with verified custom claims can broadcast announcements."
    );
    err.code = "cafeorbit/unauthorized-super-master";
    throw err;
  }
  return session;
}

/**
 * Creates a real in-app Firestore notification in `notifications/{notificationId}`
 * authorized strictly for Super Master.
 */
export async function sendSuperMasterNotification(draft, { knownRecipients = [] } = {}) {
  const session = await assertSuperMasterSession();
  const validation = validateNotificationDraft(draft, { knownRecipients });
  if (!validation.valid) {
    const err = new Error(Object.values(validation.errors)[0] || "Invalid notification input.");
    err.code = "cafeorbit/validation-error";
    err.fieldErrors = validation.errors;
    throw err;
  }

  const { db, sdk } = await getFirebaseServices();
  const { collection, doc, setDoc, serverTimestamp } = sdk.firestore;
  const ref = doc(collection(db, COLLECTIONS.NOTIFICATIONS));
  const actorName = session.profile?.fullName || session.user.email || "Super Master";

  const record = {
    notificationId: ref.id,
    ...validation.sanitized,
    createdBy: actorName,
    createdByUid: session.user.uid,
    isRead: false,
    readBy: [],
    deliveryStatus: "sent",
    createdAt: serverTimestamp(),
  };

  await setDoc(ref, record);
  return normalizeNotificationRecord({ ...record, createdAt: new Date() }, session.user.uid);
}

/**
 * Emits an idempotent event notification (e.g. Low Stock Alert) using a deterministic
 * document ID (`EVT-...`) inside `runTransaction` so retries never create duplicates.
 * Only executes directly in browser for verified Super Master; non-owner events
 * require backend Cloud Function triggers (`NOTIFICATION_EVENT_BACKEND_URL`).
 */
export async function triggerVerifiedEventNotification(eventType, entity = {}) {
  const session = await getVerifiedSession(true);
  if (
    !session?.isVerified ||
    !session.hasVerifiedClaim ||
    session.role !== USER_ROLES.SUPER_MASTER
  ) {
    return { skipped: true, reason: "backend-triggers-pending" };
  }

  const spec = buildEventNotificationSpec(eventType, entity);
  if (!spec || (!spec.targetRole && !spec.recipientId)) {
    return { skipped: true, reason: "missing-target-or-unknown-event" };
  }

  const { db, sdk } = await getFirebaseServices();
  const { doc, runTransaction, serverTimestamp } = sdk.firestore;
  const notifRef = doc(db, COLLECTIONS.NOTIFICATIONS, spec.notificationId);

  return runTransaction(db, async (tx) => {
    const existing = await tx.get(notifRef);
    if (existing.exists()) {
      return { deduplicated: true, notificationId: spec.notificationId };
    }
    tx.set(notifRef, {
      ...spec,
      recipientLabel: spec.recipientId || spec.targetRole || "Owner",
      createdBy: "System Event",
      createdByUid: session.user.uid,
      isRead: false,
      readBy: [],
      deliveryStatus: "sent",
      createdAt: serverTimestamp(),
    });
    return { deduplicated: false, notificationId: spec.notificationId };
  });
}

/**
 * Marks a permitted notification as read for the signed-in user.
 */
export async function markNotificationAsRead(notificationId) {
  const session = await getVerifiedSession(true);
  if (!session?.isVerified || !session.user) {
    const err = new Error("Sign in required to update notification status.");
    err.code = "cafeorbit/auth-required";
    throw err;
  }

  const uid = session.user.uid;
  const { db, sdk } = await getFirebaseServices();
  const { doc, runTransaction, serverTimestamp } = sdk.firestore;
  const ref = doc(db, COLLECTIONS.NOTIFICATIONS, notificationId);

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return;
    const data = snap.data() || {};
    const readBy = Array.isArray(data.readBy) ? [...data.readBy] : [];
    if (!readBy.includes(uid)) readBy.push(uid);

    const patch = {
      readBy,
      readAt: serverTimestamp(),
    };
    if (data.recipientId === uid || session.role === USER_ROLES.SUPER_MASTER) {
      patch.isRead = true;
    }
    tx.update(ref, patch);
  });
}

/**
 * Subscribes to live Firestore in-app notifications strictly scoped to the
 * authenticated user's UID and verified role.
 */
export async function subscribeToRoleNotifications({ role, uid, onUpdate, onError }) {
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

  if (role === USER_ROLES.SUPER_MASTER) {
    return onSnapshot(
      collection(db, COLLECTIONS.NOTIFICATIONS),
      (snap) => {
        const list = snap.docs.map((d) => normalizeNotificationRecord({ id: d.id, ...d.data() }, uid));
        onUpdate?.(list);
      },
      (err) => onError?.(err)
    );
  }

  // Combine personal UID listener + permitted audience listener cleanly
  let personalList = [];
  let audienceList = [];
  let personalReady = false;
  let audienceReady = false;
  let latestErr = null;

  const emitMerged = () => {
    if (latestErr && !personalReady && !audienceReady) {
      onError?.(latestErr);
      return;
    }
    const merged = new Map();
    [...personalList, ...audienceList].forEach((n) => {
      if (isNotificationVisibleToUser(n, { uid, role })) {
        merged.set(n.notificationId, n);
      }
    });
    onUpdate?.([...merged.values()]);
  };

  const unsubPersonal = onSnapshot(
    query(collection(db, COLLECTIONS.NOTIFICATIONS), where("recipientId", "==", uid)),
    (snap) => {
      personalReady = true;
      latestErr = null;
      personalList = snap.docs.map((d) => normalizeNotificationRecord({ id: d.id, ...d.data() }, uid));
      emitMerged();
    },
    (err) => {
      personalReady = true;
      latestErr = err;
      emitMerged();
    }
  );

  const audienceTargets = isStaff ? [role, "all_employees"] : ["all_customers"];
  const unsubAudience = onSnapshot(
    query(collection(db, COLLECTIONS.NOTIFICATIONS), where("targetRole", "in", audienceTargets)),
    (snap) => {
      audienceReady = true;
      latestErr = null;
      audienceList = snap.docs.map((d) => normalizeNotificationRecord({ id: d.id, ...d.data() }, uid));
      emitMerged();
    },
    (err) => {
      audienceReady = true;
      latestErr = err;
      emitMerged();
    }
  );

  return () => {
    unsubPersonal();
    unsubAudience();
  };
}
