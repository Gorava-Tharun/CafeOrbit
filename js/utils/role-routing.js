import { ROLE_LABELS, ROLE_ROUTES, USER_ROLES } from "./constants.js";

/**
 * Role-Based Routing & Access Guard Configuration (Step 5).
 *
 * Security policy:
 * - Public self-registration only permits Customer (`user`) onboarding.
 * - `chef` and `cashier` accounts require verified Firebase custom claims
 *   authorized by `super_master` via trusted backend logic.
 * - `super_master` requires verified Firebase custom claims provisioned
 *   through a secure administrative process.
 * - Client-supplied roles (URL params, form inputs, localStorage) are never trusted.
 */

export const PRIVILEGED_ROLES = Object.freeze([
  USER_ROLES.SUPER_MASTER,
  USER_ROLES.CHEF,
  USER_ROLES.CASHIER,
]);

export const ROLE_DEFINITIONS = Object.freeze({
  [USER_ROLES.SUPER_MASTER]: {
    id: USER_ROLES.SUPER_MASTER,
    label: ROLE_LABELS[USER_ROLES.SUPER_MASTER],
    route: ROLE_ROUTES[USER_ROLES.SUPER_MASTER],
    page: "super-master.html",
    requiresCustomClaim: true,
    selfRegistrable: false,
    provisioning: "Secure administrative custom-claim provisioning only",
  },
  [USER_ROLES.CHEF]: {
    id: USER_ROLES.CHEF,
    label: ROLE_LABELS[USER_ROLES.CHEF],
    route: ROLE_ROUTES[USER_ROLES.CHEF],
    page: "chef.html",
    requiresCustomClaim: true,
    selfRegistrable: false,
    provisioning: "Authorized by Super Master via backend custom claims",
  },
  [USER_ROLES.CASHIER]: {
    id: USER_ROLES.CASHIER,
    label: ROLE_LABELS[USER_ROLES.CASHIER],
    route: ROLE_ROUTES[USER_ROLES.CASHIER],
    page: "cashier.html",
    requiresCustomClaim: true,
    selfRegistrable: false,
    provisioning: "Authorized by Super Master via backend custom claims",
  },
  [USER_ROLES.USER]: {
    id: USER_ROLES.USER,
    label: ROLE_LABELS[USER_ROLES.USER],
    route: ROLE_ROUTES[USER_ROLES.USER],
    page: "user.html",
    requiresCustomClaim: false,
    selfRegistrable: true,
    provisioning: "Open customer self-registration",
  },
});

/**
 * Resolves the protected route path (`/super-master`, `/chef`, `/cashier`, `/user`)
 * for a verified role. Returns null if the role is unknown.
 * @param {string|null|undefined} verifiedRole
 * @returns {string|null}
 */
export function resolveRoleRoute(verifiedRole) {
  if (!verifiedRole || !Object.hasOwn(ROLE_ROUTES, verifiedRole)) {
    return null;
  }
  return ROLE_ROUTES[verifiedRole];
}

/**
 * Resolves the concrete HTML page URL for a verified role.
 * @param {string|null|undefined} verifiedRole
 * @returns {string}
 */
export function resolveRolePage(verifiedRole) {
  const def = verifiedRole && Object.hasOwn(ROLE_DEFINITIONS, verifiedRole)
    ? ROLE_DEFINITIONS[verifiedRole]
    : ROLE_DEFINITIONS[USER_ROLES.USER];
  return def.page;
}

/**
 * Validates employee profile status & role alignment against verified Auth token claims.
 * - Operational employees (`chef`, `cashier`) require an existing `employees/{uid}` doc
 *   with `isActive === true` and matching `role`.
 * - Legacy `super_master` accounts without an `employees/{uid}` doc are permitted unless
 *   explicitly deactivated or assigned a conflicting role there (matches `firestore.rules`).
 */
export function verifyEmployeeAccountAccess(
  verifiedRole,
  hasVerifiedClaim,
  employeeProfile,
  { lookupError = null } = {}
) {
  if (!hasVerifiedClaim || !verifiedRole || verifiedRole === USER_ROLES.USER) {
    return {
      allowed: true,
      status: "customer",
      errorCode: "",
      message: "",
    };
  }

  const isSuperMasterRole = verifiedRole === USER_ROLES.SUPER_MASTER;
  const isOperationalStaff =
    verifiedRole === USER_ROLES.CHEF || verifiedRole === USER_ROLES.CASHIER;

  if (!isSuperMasterRole && !isOperationalStaff) {
    return {
      allowed: false,
      status: "invalid-role",
      errorCode: "cafeorbit/employee-access-denied",
      message: "Unrecognized staff role claim. Contact the CafeOrbit administrator.",
    };
  }

  if (lookupError) {
    return {
      allowed: false,
      status: "lookup-failed",
      errorCode: "cafeorbit/employee-verification-failed",
      message:
        lookupError?.code === "permission-denied"
          ? "Unable to verify employee permissions in Cloud Firestore. Confirm security rules are published and try again."
          : "Unable to verify active employee status in Cloud Firestore. Please try again.",
    };
  }

  if (!employeeProfile) {
    if (isSuperMasterRole) {
      return {
        allowed: true,
        status: "legacy-super-master",
        errorCode: "",
        message: "",
      };
    }
    return {
      allowed: false,
      status: "missing-employee",
      errorCode: "cafeorbit/employee-missing",
      message: "Your employee profile was not found in Cloud Firestore. Contact the cafe administrator.",
    };
  }

  if (employeeProfile.isActive !== true) {
    return {
      allowed: false,
      status: "inactive-employee",
      errorCode: "auth/user-disabled",
      message: "This employee account has been deactivated by the CafeOrbit administrator.",
    };
  }

  const recordRole = String(employeeProfile.role || "").trim();
  if (isOperationalStaff && recordRole !== verifiedRole) {
    return {
      allowed: false,
      status: "role-mismatch",
      errorCode: "cafeorbit/employee-role-mismatch",
      message: "Your employee profile role does not match your signed-in claim. Contact the cafe administrator.",
    };
  }
  if (isSuperMasterRole && recordRole && recordRole !== USER_ROLES.SUPER_MASTER) {
    return {
      allowed: false,
      status: "role-mismatch",
      errorCode: "cafeorbit/employee-role-mismatch",
      message: "Your employee record role conflicts with Super Master access. Contact the cafe administrator.",
    };
  }

  return {
    allowed: true,
    status: "active-employee",
    errorCode: "",
    message: "",
  };
}

/**
 * Strict route authorization check:
 * - Requires an authenticated, verified session (`isVerified === true`).
 * - Blocks deactivated customer profiles (`profile?.isActive === false`) and
 *   unauthorized/inactive employee sessions (`employeeAuthorized === false`).
 * - Privileged roles (`super_master`, `chef`, `cashier`) strictly require
 *   `hasVerifiedClaim === true` from Firebase ID token custom claims.
 * - Customers (`user`) may only access `user` routes.
 * @param {{ isVerified?: boolean, role?: string, hasVerifiedClaim?: boolean, profile?: { isActive?: boolean }, employeeAuthorized?: boolean }|null|undefined} verifiedSession
 * @param {string} requiredRole
 * @returns {boolean}
 */
export function canAccessRoleRoute(verifiedSession, requiredRole) {
  if (!verifiedSession || verifiedSession.isVerified !== true) {
    return false;
  }
  if (!requiredRole || !Object.hasOwn(ROLE_DEFINITIONS, requiredRole)) {
    return false;
  }
  if (verifiedSession.profile?.isActive === false) {
    return false;
  }
  if (verifiedSession.employeeAuthorized === false) {
    return false;
  }
  const def = ROLE_DEFINITIONS[requiredRole];
  if (def.requiresCustomClaim && verifiedSession.hasVerifiedClaim !== true) {
    return false;
  }
  return verifiedSession.role === requiredRole;
}
