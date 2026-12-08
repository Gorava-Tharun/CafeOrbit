import { getFirebaseServices } from "./firebase.js";
import { COLLECTIONS } from "./firestore-service.js";
import { getVerifiedSession } from "./auth-service.js";
import { USER_ROLES } from "../utils/constants.js";
import { validateCustomerProfileEdit } from "../utils/customer-validation.js";

/**
 * Optional Admin SDK endpoint placeholder for disabling Firebase Auth login tokens
 * when a customer is deactivated. Left null until Cloud Functions are deployed.
 */
export const CUSTOMER_AUTH_ADMIN_BACKEND_URL = null;

async function assertSuperMasterSession() {
  const session = await getVerifiedSession(true);
  if (
    !session?.isVerified ||
    !session.hasVerifiedClaim ||
    session.role !== USER_ROLES.SUPER_MASTER
  ) {
    const err = new Error(
      "Only an authenticated Super Master with verified custom claims can manage CafeOrbit customer accounts."
    );
    err.code = "cafeorbit/unauthorized-super-master";
    throw err;
  }
  return session;
}

/**
 * Allows an active signed-in customer to update strictly their own safe profile
 * fields (`fullName`, `phone`, `updatedAt`) matching `firestore.rules`.
 */
export async function updateOwnCustomerProfile(input) {
  const session = await getVerifiedSession(true);
  if (!session?.isVerified || !session.user) {
    const err = new Error("Please sign in to update your profile.");
    err.code = "cafeorbit/auth-required";
    throw err;
  }
  const check = validateCustomerProfileEdit({ ...input, notes: "" });
  if (!check.valid) {
    const err = new Error(Object.values(check.errors)[0] || "Invalid profile details.");
    err.code = "cafeorbit/validation-error";
    err.fieldErrors = check.errors;
    throw err;
  }
  const { db, sdk } = await getFirebaseServices();
  const { doc, updateDoc, serverTimestamp } = sdk.firestore;
  const patch = {
    fullName: check.sanitized.fullName,
    phone: check.sanitized.phone,
    updatedAt: serverTimestamp(),
  };
  await updateDoc(doc(db, COLLECTIONS.USERS, session.user.uid), patch);
  return patch;
}

/**
 * Updates permitted profile fields (`fullName`, `phone`, `notes`, `updatedAt`)
 * in `users/{uid}` without ever touching `role`, `uid`, or Auth privileges.
 */
export async function updateCustomerProfileByOwner(uid, input) {
  await assertSuperMasterSession();
  const check = validateCustomerProfileEdit(input);
  if (!check.valid) {
    const err = new Error(Object.values(check.errors)[0] || "Invalid customer profile fields.");
    err.code = "cafeorbit/validation-error";
    err.fieldErrors = check.errors;
    throw err;
  }

  const { db, sdk } = await getFirebaseServices();
  const { doc, updateDoc, serverTimestamp } = sdk.firestore;
  const patch = {
    fullName: check.sanitized.fullName,
    phone: check.sanitized.phone,
    notes: check.sanitized.notes,
    updatedAt: serverTimestamp(),
  };
  await updateDoc(doc(db, COLLECTIONS.USERS, uid), patch);
  return patch;
}

/**
 * Safely activates or deactivates a customer Firestore profile (`users/{uid}.isActive`)
 * without deleting historical records or mutating Firebase Auth privileges from frontend.
 */
export async function setCustomerAccountStatus(uid, isActive) {
  await assertSuperMasterSession();
  const { db, sdk } = await getFirebaseServices();
  const { doc, updateDoc, serverTimestamp } = sdk.firestore;
  await updateDoc(doc(db, COLLECTIONS.USERS, uid), {
    isActive: Boolean(isActive),
    updatedAt: serverTimestamp(),
  });
  return {
    isActive: Boolean(isActive),
    authTokenDisabledViaBackend: Boolean(CUSTOMER_AUTH_ADMIN_BACKEND_URL),
  };
}
