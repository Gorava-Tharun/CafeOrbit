import { getFirebaseServices, isFirebaseConfigured } from "./firebase.js";
import {
  createCustomerProfile,
  getEmployeeProfile,
  getUserProfile,
  recoverMissingCustomerProfile,
} from "./firestore-service.js";
import { USER_ROLES } from "../utils/constants.js";
import {
  PRIVILEGED_ROLES,
  resolveRolePage,
  resolveRoleRoute,
  verifyEmployeeAccountAccess,
} from "../utils/role-routing.js";

const PENDING_PROFILE_KEY = "cafeorbit-pending-profile";

function savePendingProfileNotice(uid, { fullName, phone }) {
  // Never store passwords or tokens — store only non-sensitive profile recovery fields
  try {
    sessionStorage.setItem(
      PENDING_PROFILE_KEY,
      JSON.stringify({ uid, fullName: String(fullName || ""), phone: String(phone || "") })
    );
  } catch {
    // Ignore storage errors
  }
}

function readPendingProfileNotice(uid) {
  try {
    const raw = sessionStorage.getItem(PENDING_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.uid === uid ? parsed : null;
  } catch {
    return null;
  }
}

function clearPendingProfileNotice() {
  try {
    sessionStorage.removeItem(PENDING_PROFILE_KEY);
  } catch {
    // Ignore
  }
}

async function runWithTimeout(promise, timeoutMs = 2000, label = "Firestore lookup") {
  let timerId = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timerId = setTimeout(() => {
          const err = new Error(`${label} timed out.`);
          err.code = "cafeorbit/profile-timeout";
          reject(err);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timerId !== null) clearTimeout(timerId);
  }
}

async function getUserProfileSafe(uid, timeoutMs = 2000) {
  return runWithTimeout(getUserProfile(uid), timeoutMs, "Firestore profile lookup");
}

async function getEmployeeProfileSafe(uid, timeoutMs = 2000) {
  return runWithTimeout(getEmployeeProfile(uid), timeoutMs, "Firestore employee lookup");
}

async function resolveEmployeeContext(uid, verifiedRole, hasVerifiedClaim, timeoutMs = 2000) {
  if (!hasVerifiedClaim) {
    return {
      employeeProfile: null,
      employeeAccess: verifyEmployeeAccountAccess(verifiedRole, false, null),
    };
  }

  let employeeProfile = null;
  let lookupError = null;
  try {
    employeeProfile = await getEmployeeProfileSafe(uid, timeoutMs);
  } catch (err) {
    lookupError = err;
  }

  return {
    employeeProfile,
    employeeAccess: verifyEmployeeAccountAccess(verifiedRole, hasVerifiedClaim, employeeProfile, {
      lookupError,
    }),
  };
}

/**
 * Derives verified role exclusively from Firebase ID token custom claims
 * for privileged roles (`super_master`, `chef`, `cashier`), defaulting to `user`.
 * Never trusts client-supplied or browser-stored roles.
 */
function resolveVerifiedSessionRole(tokenResult) {
  const claimRole = tokenResult?.claims?.role;
  const hasVerifiedClaim =
    typeof claimRole === "string" && PRIVILEGED_ROLES.includes(claimRole);
  const verifiedRole = hasVerifiedClaim ? claimRole : USER_ROLES.USER;
  return { verifiedRole, hasVerifiedClaim };
}

/**
 * Maps Firebase Auth and Firestore error codes to clear user-facing messages.
 * @param {unknown} error
 * @returns {string}
 */
export function mapAuthError(error) {
  const code = error?.code || "";
  switch (code) {
    case "firebase/not-configured":
      return "Firebase project is not configured yet. Please add your Firebase Web App credentials in js/services/firebase-config.js.";
    case "auth/operation-not-allowed":
      return "Email/Password sign-in is not enabled yet in Firebase Console -> Authentication -> Sign-in method.";
    case "auth/configuration-not-found":
      return "Firebase Authentication is not initialized in Firebase Console yet. Click Get Started under Authentication and enable Email/Password.";
    case "auth/email-already-in-use":
      return "An account with this email address already exists. Please sign in or reset your password.";
    case "auth/invalid-email":
      return "Please enter a valid email address.";
    case "auth/weak-password":
      return "Password is too weak. Use at least 8 characters with uppercase, lowercase, number, and symbol.";
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "Incorrect email address or password.";
    case "auth/too-many-requests":
      return "Too many attempts. Please wait a few minutes before trying again.";
    case "auth/user-disabled":
      return "This account has been disabled. Contact the cafe administrator.";
    case "auth/user-token-expired":
    case "auth/requires-recent-login":
      return "Your session has expired. Please sign in again.";
    case "auth/network-request-failed":
      return "Network error while contacting Firebase. Check your connection and try again.";
    case "permission-denied":
      return "Firestore permission denied. Please publish CafeOrbit's firestore.rules in Firebase Console.";
    case "cafeorbit/employee-missing":
    case "cafeorbit/employee-role-mismatch":
    case "cafeorbit/employee-verification-failed":
    case "cafeorbit/employee-access-denied":
      return error?.message || "Employee account verification failed. Contact the cafe administrator.";
    default:
      return error?.message || "Authentication request failed. Please try again.";
  }
}

/**
 * Registers a new customer in Firebase Authentication and creates their
 * Firestore `users/{uid}` document with `role: "user"`.
 * Handles partial registration safely if Firestore creation fails.
 */
export async function registerCustomer({ fullName, email, phone, password }) {
  const { auth, sdk } = await getFirebaseServices();
  const { createUserWithEmailAndPassword, updateProfile } = sdk.auth;

  const credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
  const { user } = credential;

  try {
    await updateProfile(user, { displayName: fullName.trim() });
  } catch {
    // Non-fatal displayName sync
  }

  try {
    const profile = await createCustomerProfile(user.uid, { fullName, email, phone });
    clearPendingProfileNotice();
    return { user, profile, partialRecoveryNeeded: false };
  } catch (firestoreErr) {
    savePendingProfileNotice(user.uid, { fullName, phone });
    const wrapped = new Error(
      "Your login account was created, but saving your profile to Firestore failed. Click 'Complete Profile Setup' or sign in again to retry.",
      { cause: firestoreErr }
    );
    wrapped.code = "cafeorbit/partial-registration";
    wrapped.user = user;
    throw wrapped;
  }
}

/**
 * Signs in an existing user with Firebase Email/Password authentication,
 * verifies custom claims via `getIdTokenResult(true)`, and recovers missing customer profiles.
 */
export async function loginWithEmail({ email, password, remember = false }) {
  const { auth, sdk } = await getFirebaseServices();
  const {
    signInWithEmailAndPassword,
    setPersistence,
    browserLocalPersistence,
    browserSessionPersistence,
  } = sdk.auth;

  await setPersistence(auth, remember ? browserLocalPersistence : browserSessionPersistence);
  const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
  const { user } = credential;

  const tokenResult = await user.getIdTokenResult(true);
  const { verifiedRole, hasVerifiedClaim } = resolveVerifiedSessionRole(tokenResult);

  let profile = null;
  let profileError = null;
  try {
    profile = await getUserProfileSafe(user.uid, 3000);
    if (!profile && !hasVerifiedClaim) {
      const pending = readPendingProfileNotice(user.uid) || {};
      profile = await recoverMissingCustomerProfile(user, pending);
      clearPendingProfileNotice();
    }
  } catch (err) {
    profileError = err;
  }

  if (profile?.isActive === false) {
    await sdk.auth.signOut(auth);
    const disabledErr = new Error("This account has been disabled. Contact the cafe administrator.");
    disabledErr.code = "auth/user-disabled";
    throw disabledErr;
  }

  const { employeeProfile, employeeAccess } = await resolveEmployeeContext(
    user.uid,
    verifiedRole,
    hasVerifiedClaim,
    3000
  );

  if (hasVerifiedClaim && !employeeAccess.allowed) {
    await sdk.auth.signOut(auth);
    const empErr = new Error(
      employeeAccess.message || "This employee account is missing or deactivated. Contact the cafe administrator."
    );
    empErr.code = employeeAccess.errorCode || "auth/user-disabled";
    throw empErr;
  }

  return {
    user,
    profile,
    employeeProfile,
    employeeAuthorized: employeeAccess.allowed,
    accessStatus: employeeAccess.status,
    profileError,
    verifiedRole,
    hasVerifiedClaim,
    targetRoute: resolveRoleRoute(verifiedRole) || resolveRoleRoute(USER_ROLES.USER),
    targetPage: resolveRolePage(verifiedRole),
  };
}

/**
 * Sends a Firebase password reset email.
 */
export async function sendPasswordReset(email) {
  const { auth, sdk } = await getFirebaseServices();
  const { sendPasswordResetEmail } = sdk.auth;
  await sendPasswordResetEmail(auth, email.trim());
}

/**
 * Signs out the current Firebase user cleanly.
 */
export async function logoutCurrentUser() {
  if (!isFirebaseConfigured()) return;
  const { auth, sdk } = await getFirebaseServices();
  await sdk.auth.signOut(auth);
  clearPendingProfileNotice();
}

/**
 * Resolves the current authenticated user with a fresh custom-claim check.
 * Signs out automatically if the token is expired or revoked.
 */
export async function getVerifiedSession(forceRefresh = false) {
  if (!isFirebaseConfigured()) {
    return { configured: false, isVerified: false, user: null, profile: null, role: null, hasVerifiedClaim: false };
  }

  const { auth, sdk } = await getFirebaseServices();
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) {
    return { configured: true, isVerified: false, user: null, profile: null, role: null, hasVerifiedClaim: false };
  }

  try {
    const tokenResult = await user.getIdTokenResult(forceRefresh);
    const { verifiedRole, hasVerifiedClaim } = resolveVerifiedSessionRole(tokenResult);
    let profile = null;
    try {
      profile = await getUserProfileSafe(user.uid);
    } catch {
      profile = null;
    }
    const { employeeProfile, employeeAccess } = await resolveEmployeeContext(
      user.uid,
      verifiedRole,
      hasVerifiedClaim
    );
    return {
      configured: true,
      isVerified: true,
      user,
      profile,
      employeeProfile,
      employeeAuthorized: employeeAccess.allowed,
      accessStatus: employeeAccess.status,
      accessDeniedMessage: employeeAccess.message,
      role: verifiedRole,
      hasVerifiedClaim,
    };
  } catch (err) {
    if (err?.code === "auth/user-token-expired" || err?.code === "auth/user-disabled") {
      await sdk.auth.signOut(auth);
      return { configured: true, isVerified: false, user: null, profile: null, employeeProfile: null, employeeAuthorized: false, role: null, hasVerifiedClaim: false, expired: true };
    }
    throw err;
  }
}

/**
 * Subscribes to Firebase Authentication state changes and verifies active tokens
 * so expired or revoked sessions are caught cleanly.
 */
export async function observeAuthState(callback) {
  if (!isFirebaseConfigured()) {
    callback({ configured: false, isVerified: false, user: null, profile: null, employeeProfile: null, employeeAuthorized: false, role: null, hasVerifiedClaim: false });
    return () => {};
  }

  const { auth, sdk } = await getFirebaseServices();
  return sdk.auth.onAuthStateChanged(auth, async (user) => {
    if (!user) {
      callback({ configured: true, isVerified: false, user: null, profile: null, employeeProfile: null, employeeAuthorized: false, role: null, hasVerifiedClaim: false });
      return;
    }

    try {
      const tokenResult = await user.getIdTokenResult();
      const { verifiedRole, hasVerifiedClaim } = resolveVerifiedSessionRole(tokenResult);
      let profile = null;
      try {
        profile = await getUserProfileSafe(user.uid);
      } catch {
        profile = null;
      }
      const { employeeProfile, employeeAccess } = await resolveEmployeeContext(
        user.uid,
        verifiedRole,
        hasVerifiedClaim
      );
      callback({
        configured: true,
        isVerified: true,
        user,
        profile,
        employeeProfile,
        employeeAuthorized: employeeAccess.allowed,
        accessStatus: employeeAccess.status,
        accessDeniedMessage: employeeAccess.message,
        role: verifiedRole,
        hasVerifiedClaim,
      });
    } catch (err) {
      if (err?.code === "auth/user-token-expired" || err?.code === "auth/user-disabled") {
        await sdk.auth.signOut(auth);
        callback({ configured: true, isVerified: false, user: null, profile: null, employeeProfile: null, employeeAuthorized: false, role: null, hasVerifiedClaim: false, expired: true });
        return;
      }
      callback({
        configured: true,
        isVerified: true,
        user,
        profile: null,
        employeeProfile: null,
        employeeAuthorized: true,
        accessStatus: "customer",
        accessDeniedMessage: "",
        role: USER_ROLES.USER,
        hasVerifiedClaim: false,
      });
    }
  });
}

export { recoverMissingCustomerProfile };
