import { getVerifiedSession, logoutCurrentUser } from "../services/auth-service.js";
import { USER_ROLES } from "./constants.js";
import {
  ROLE_DEFINITIONS,
  canAccessRoleRoute,
  resolveRolePage,
} from "./role-routing.js";

/**
 * Resolves the required role for the current dashboard page from
 * `data-required-role` on `<body>`, URL pathname (`/super-master`, `/chef`, `/cashier`, `/user`),
 * or `?role=` query parameter on `dashboards.html`.
 */
export function resolveRequestedDashboardRole() {
  const bodyRole = document.body?.dataset?.requiredRole;
  if (bodyRole && Object.hasOwn(ROLE_DEFINITIONS, bodyRole)) {
    return bodyRole;
  }

  const pathname = window.location.pathname.toLowerCase();
  if (pathname.includes("super-master")) return USER_ROLES.SUPER_MASTER;
  if (pathname.includes("chef")) return USER_ROLES.CHEF;
  if (pathname.includes("cashier")) return USER_ROLES.CASHIER;
  if (pathname.includes("user")) return USER_ROLES.USER;

  const queryRole = new URLSearchParams(window.location.search).get("role");
  if (queryRole && Object.hasOwn(ROLE_DEFINITIONS, queryRole)) {
    return queryRole;
  }

  return USER_ROLES.USER;
}

/**
 * Enforces authentication and verified custom-claim authorization
 * before revealing any dashboard shell UI.
 *
 * - Unauthenticated users -> redirected to `login.html?reason=auth-required`
 * - Unauthorized roles -> dashboard stays hidden and Access Denied view is shown
 */
export async function enforceProtectedDashboardAccess() {
  const gateEl = document.getElementById("auth-gate-view");
  const deniedEl = document.getElementById("auth-denied-view");
  const shellEl = document.getElementById("dashboard-shell");

  if (!shellEl) return null;

  const requiredRole = resolveRequestedDashboardRole();
  const requiredDef = ROLE_DEFINITIONS[requiredRole];

  let session;
  try {
    session = await getVerifiedSession(true);
  } catch {
    session = { isVerified: false, user: null, role: null, hasVerifiedClaim: false };
  }

  if (!session?.isVerified || !session.user) {
    const loginUrl = new URL("login.html", window.location.href);
    loginUrl.searchParams.set("reason", session?.expired ? "session-expired" : "auth-required");
    window.location.replace(loginUrl.toString());
    return null;
  }

  const isAccountDisabled =
    session.profile?.isActive === false || session.accessStatus === "inactive-employee";
  const isEmployeeBlocked = session.employeeAuthorized === false;

  if (!canAccessRoleRoute(session, requiredRole) || isAccountDisabled || isEmployeeBlocked) {
    if (gateEl) gateEl.hidden = true;
    shellEl.hidden = true;
    shellEl.setAttribute("inert", "");

    if (deniedEl) {
      deniedEl.hidden = false;
      const msgEl = document.getElementById("auth-denied-message");
      const safeHomeBtn = document.getElementById("auth-denied-home-btn");
      const logoutBtn = document.getElementById("auth-denied-logout-btn");

      const currentDef = ROLE_DEFINITIONS[session.role] || ROLE_DEFINITIONS[USER_ROLES.USER];
      if (msgEl) {
        if (isAccountDisabled) {
          msgEl.textContent = "This account has been deactivated by the CafeOrbit administrator.";
        } else if (isEmployeeBlocked && session.accessDeniedMessage) {
          msgEl.textContent = session.accessDeniedMessage;
        } else {
          msgEl.textContent = requiredDef.requiresCustomClaim
            ? `Restricted route (${requiredDef.route}). Access to ${requiredDef.label} requires verified Firebase custom claims. Your verified role is ${currentDef.label}.`
            : `You do not have permission to view ${requiredDef.label}.`;
        }
      }

      if (safeHomeBtn) {
        if (isAccountDisabled || isEmployeeBlocked) {
          safeHomeBtn.hidden = true;
        } else {
          safeHomeBtn.hidden = false;
          safeHomeBtn.setAttribute("href", resolveRolePage(session.role));
          safeHomeBtn.textContent = `Go to ${currentDef.label}`;
        }
      }

      logoutBtn?.addEventListener("click", async () => {
        await logoutCurrentUser();
        window.location.assign("login.html");
      });
    }

    return null;
  }

  if (gateEl) gateEl.hidden = true;
  if (deniedEl) deniedEl.hidden = true;
  shellEl.removeAttribute("inert");
  shellEl.hidden = false;

  return { session, requiredRole };
}
