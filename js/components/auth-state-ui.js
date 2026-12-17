import {
  logoutCurrentUser,
  mapAuthError,
  observeAuthState,
} from "../services/auth-service.js";
import { resolveRolePage } from "../utils/role-routing.js";
import { showToast } from "./toast.js";

/**
 * Monitors Firebase Authentication state across pages and toggles
 * guest (Login/Register) vs signed-in (Workspace link, User badge + Logout) controls.
 */
export function initAuthStateUI() {
  const guestEls = document.querySelectorAll("[data-auth-guest]");
  const userEls = document.querySelectorAll("[data-auth-user]");
  const nameEls = document.querySelectorAll("[data-auth-name]");
  const portalLinks = document.querySelectorAll("[data-auth-portal-link]");
  const logoutBtns = document.querySelectorAll("[data-logout-btn]");

  const renderSignedOut = () => {
    guestEls.forEach((el) => el.toggleAttribute("hidden", false));
    userEls.forEach((el) => el.toggleAttribute("hidden", true));
    nameEls.forEach((el) => {
      el.textContent = "";
    });
  };

  const renderSignedIn = ({ user, profile, employeeProfile, role, employeeAuthorized }) => {
    const displayName =
      employeeProfile?.fullName || profile?.fullName || user.displayName || user.email || "Account";
    const accountBlocked = profile?.isActive === false || employeeAuthorized === false;
    const targetPage = resolveRolePage(role);
    guestEls.forEach((el) => el.toggleAttribute("hidden", true));
    userEls.forEach((el) => el.toggleAttribute("hidden", false));
    nameEls.forEach((el) => {
      el.textContent = displayName;
    });
    portalLinks.forEach((link) => {
      link.toggleAttribute("hidden", accountBlocked);
      if (!accountBlocked) {
        link.setAttribute("href", targetPage);
      }
    });
  };

  logoutBtns.forEach((btn) => {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        await logoutCurrentUser();
        renderSignedOut();
        showToast({
          title: "Signed Out",
          message: "You have been logged out of CafeOrbit.",
          variant: "info",
        });
      } catch (err) {
        showToast({
          title: "Logout Failed",
          message: mapAuthError(err),
          variant: "error",
        });
      } finally {
        btn.disabled = false;
      }
    });
  });

  observeAuthState(({ configured, user, profile, employeeProfile, employeeAuthorized, role, expired }) => {
    if (!configured || !user) {
      renderSignedOut();
      if (expired) {
        showToast({
          title: "Session Expired",
          message: "Your session expired. Please sign in again.",
          variant: "warning",
        });
      }
      return;
    }
    renderSignedIn({ user, profile, employeeProfile, role, employeeAuthorized });
  }).catch(() => {
    renderSignedOut();
  });
}
