import {
  logoutCurrentUser,
  mapAuthError,
  observeAuthState,
} from "../services/auth-service.js";
import { showToast } from "./toast.js";

/**
 * Monitors Firebase Authentication state across pages and toggles
 * guest (Login/Register) vs signed-in (User badge + Logout) controls.
 */
export function initAuthStateUI() {
  const guestEls = document.querySelectorAll("[data-auth-guest]");
  const userEls = document.querySelectorAll("[data-auth-user]");
  const nameEls = document.querySelectorAll("[data-auth-name]");
  const logoutBtns = document.querySelectorAll("[data-logout-btn]");

  const renderSignedOut = () => {
    guestEls.forEach((el) => el.toggleAttribute("hidden", false));
    userEls.forEach((el) => el.toggleAttribute("hidden", true));
    nameEls.forEach((el) => {
      el.textContent = "";
    });
  };

  const renderSignedIn = (user, profile) => {
    const displayName = profile?.fullName || user.displayName || user.email || "Account";
    guestEls.forEach((el) => el.toggleAttribute("hidden", true));
    userEls.forEach((el) => el.toggleAttribute("hidden", false));
    nameEls.forEach((el) => {
      el.textContent = displayName;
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

  observeAuthState(({ configured, user, profile, expired }) => {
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
    renderSignedIn(user, profile);
  }).catch(() => {
    renderSignedOut();
  });
}
