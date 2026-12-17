/**
 * Shared CafeOrbit application constants and role metadata.
 * Role values and routes map to future Firebase Authentication custom claims.
 */

export const STORAGE_KEYS = Object.freeze({
  COLOR_SCHEME: "cafeorbit-color-scheme",
});

export const USER_ROLES = Object.freeze({
  SUPER_MASTER: "super_master",
  CHEF: "chef",
  CASHIER: "cashier",
  USER: "user",
});

export const ROLE_LABELS = Object.freeze({
  [USER_ROLES.SUPER_MASTER]: "Super Master – Cafe Owner",
  [USER_ROLES.CHEF]: "Chef – Kitchen Management",
  [USER_ROLES.CASHIER]: "Cashier – Billing Management",
  [USER_ROLES.USER]: "User – Customer",
});

export const ROLE_ROUTES = Object.freeze({
  [USER_ROLES.SUPER_MASTER]: "/super-master",
  [USER_ROLES.CHEF]: "/chef",
  [USER_ROLES.CASHIER]: "/cashier",
  [USER_ROLES.USER]: "/user",
});

export const OPERATIONAL_EMPLOYEE_ROLES = Object.freeze([
  USER_ROLES.CHEF,
  USER_ROLES.CASHIER,
]);
