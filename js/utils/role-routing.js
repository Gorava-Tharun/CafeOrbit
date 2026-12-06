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
 * Strict route authorization check:
 * - Requires an authenticated, verified session (`isVerified === true`).
 * - Privileged roles (`super_master`, `chef`, `cashier`) strictly require
 *   `hasVerifiedClaim === true` from Firebase ID token custom claims.
 * - Customers (`user`) may only access `user` routes.
 * @param {{ isVerified?: boolean, role?: string, hasVerifiedClaim?: boolean }|null|undefined} verifiedSession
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
  const def = ROLE_DEFINITIONS[requiredRole];
  if (def.requiresCustomClaim && verifiedSession.hasVerifiedClaim !== true) {
    return false;
  }
  return verifiedSession.role === requiredRole;
}
