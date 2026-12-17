import { getFirebaseServices } from "./firebase.js";
import { USER_ROLES } from "../utils/constants.js";

/**
 * Canonical Firestore collection names for CafeOrbit (Step 5).
 * No fake live records are seeded by frontend code.
 */
export const COLLECTIONS = Object.freeze({
  USERS: "users",
  EMPLOYEES: "employees",
  MENU: "menu",
  CATEGORIES: "categories",
  ORDERS: "orders",
  INVENTORY: "inventory",
  INVENTORY_TRANSACTIONS: "inventoryTransactions",
  SUPPLIERS: "suppliers",
  BILLS: "bills",
  PAYMENTS: "payments",
  NOTIFICATIONS: "notifications",
  CAFE_SETTINGS: "cafeSettings",
});

/**
 * Normalizes an Indian mobile string for consistent storage without spaces/punctuation.
 * @param {string} phone
 * @returns {string}
 */
export function normalizeIndianPhone(phone) {
  const cleaned = String(phone || "").replace(/[\s\-()]/g, "");
  if (cleaned.startsWith("+91")) return cleaned;
  if (cleaned.startsWith("91") && cleaned.length === 12) return `+${cleaned}`;
  if (cleaned.startsWith("0") && cleaned.length === 11) return `+91${cleaned.slice(1)}`;
  return `+91${cleaned}`;
}

/**
 * Reads an existing user profile from `users/{uid}` or returns null if missing.
 */
export async function getUserProfile(uid) {
  const { db, sdk } = await getFirebaseServices();
  const { doc, getDoc } = sdk.firestore;

  const snap = await getDoc(doc(db, COLLECTIONS.USERS, uid));
  return snap.exists() ? snap.data() : null;
}

/**
 * Reads an existing staff profile from `employees/{uid}` or returns null if missing.
 */
export async function getEmployeeProfile(uid) {
  if (!uid) return null;
  const { db, sdk } = await getFirebaseServices();
  const { doc, getDoc } = sdk.firestore;

  const snap = await getDoc(doc(db, COLLECTIONS.EMPLOYEES, uid));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

/**
 * Creates a new customer document in `users/{uid}` enforcing `role: "user"`.
 * Checks for an existing profile first so duplicate profiles are never created,
 * and strips/ignores any client-submitted privileged role fields.
 */
export async function createCustomerProfile(uid, { fullName, email, phone }) {
  const { db, sdk } = await getFirebaseServices();
  const { doc, getDoc, setDoc, serverTimestamp } = sdk.firestore;

  const userRef = doc(db, COLLECTIONS.USERS, uid);
  const existingSnap = await getDoc(userRef);
  if (existingSnap.exists()) {
    return existingSnap.data();
  }

  // Trusted application logic always assigns normal customer role 'user'
  const payload = {
    uid,
    fullName: String(fullName || "").trim(),
    email: String(email || "").trim().toLowerCase(),
    phone: normalizeIndianPhone(phone),
    role: USER_ROLES.USER,
    photoURL: null,
    isActive: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  await setDoc(userRef, payload);
  return payload;
}

/**
 * Recovery helper for partial registration:
 * Ensures a signed-in user has a customer profile in `users/{uid}` if the initial
 * Firestore write failed after Auth account creation, without overwriting existing docs.
 */
export async function recoverMissingCustomerProfile(user, fallbackFields = {}) {
  const existing = await getUserProfile(user.uid);
  if (existing) return existing;

  return createCustomerProfile(user.uid, {
    fullName: fallbackFields.fullName || user.displayName || "CafeOrbit Customer",
    email: user.email || "",
    phone: fallbackFields.phone || "",
  });
}
