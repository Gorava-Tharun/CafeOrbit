import { attachFieldValidators, validateFormAndFocus } from "../utils/validation.js";
import { USER_ROLES } from "../utils/constants.js";
import { resolveRolePage } from "../utils/role-routing.js";
import {
  loginWithEmail,
  mapAuthError,
  recoverMissingCustomerProfile,
  registerCustomer,
  sendPasswordReset,
} from "../services/auth-service.js";
import { showToast } from "./toast.js";

function showBanner(banner, state, message) {
  if (!banner) return;
  banner.dataset.state = state;
  banner.textContent = message;
}

function setButtonLoading(button, loading, loadingLabel) {
  if (!button) return;
  if (loading) {
    button.dataset.originalLabel = button.textContent.trim();
    button.classList.add("is-loading");
    button.setAttribute("aria-disabled", "true");
    button.textContent = "";
    const spinner = document.createElement("span");
    spinner.className = "spinner";
    spinner.setAttribute("aria-hidden", "true");
    const text = document.createElement("span");
    text.textContent = loadingLabel;
    button.append(spinner, text);
  } else {
    button.classList.remove("is-loading");
    button.removeAttribute("aria-disabled");
    button.textContent = button.dataset.originalLabel || "Submit";
  }
}

function getDestinationUrl(verifiedRole) {
  return resolveRolePage(verifiedRole || USER_ROLES.USER);
}

function showLoginReasonBanner(loginBanner) {
  if (!loginBanner) return;
  const reason = new URLSearchParams(window.location.search).get("reason");
  if (reason === "auth-required") {
    showBanner(loginBanner, "error", "Please sign in with your CafeOrbit account to access that workspace.");
  } else if (reason === "session-expired") {
    showBanner(loginBanner, "error", "Your session expired or is no longer valid. Please sign in again.");
  } else if (reason === "account-disabled") {
    showBanner(loginBanner, "error", "Your account is currently disabled. Contact a CafeOrbit administrator.");
  }
}

function initPasswordToggles() {
  document.querySelectorAll("[data-toggle-password]").forEach((toggleBtn) => {
    const inputId = toggleBtn.dataset.togglePassword;
    const input = document.getElementById(inputId);
    if (!input) return;

    const eyeOpen = toggleBtn.querySelector("[data-eye-open]");
    const eyeClosed = toggleBtn.querySelector("[data-eye-closed]");
    const isConfirm = inputId.includes("confirm");

    toggleBtn.addEventListener("click", () => {
      const reveal = input.type === "password";
      input.type = reveal ? "text" : "password";
      toggleBtn.setAttribute("aria-pressed", String(reveal));
      toggleBtn.setAttribute(
        "aria-label",
        reveal
          ? (isConfirm ? "Hide confirm password" : "Hide password")
          : (isConfirm ? "Show confirm password" : "Show password")
      );
      if (eyeOpen && eyeClosed) {
        eyeOpen.toggleAttribute("hidden", reveal);
        eyeClosed.toggleAttribute("hidden", !reveal);
      }
    });
  });
}

function initResetDialog(loginBanner) {
  const dialog = document.getElementById("reset-dialog");
  const openBtn = document.getElementById("open-reset-dialog");
  const resetForm = document.getElementById("reset-form");
  const resetBanner = document.getElementById("reset-banner");
  const resetSubmit = document.getElementById("reset-submit");
  if (!dialog || !openBtn || !resetForm) return;

  attachFieldValidators(resetForm);

  openBtn.addEventListener("click", () => {
    const loginEmail = document.getElementById("login-email");
    const resetEmail = document.getElementById("reset-email");
    if (resetBanner) {
      delete resetBanner.dataset.state;
      resetBanner.textContent = "";
    }
    if (loginEmail?.value && resetEmail && !resetEmail.value) {
      resetEmail.value = loginEmail.value;
    }
    dialog.showModal();
  });

  dialog.querySelectorAll("[data-close-dialog]").forEach((closeBtn) => {
    closeBtn.addEventListener("click", () => dialog.close("cancel"));
  });

  resetForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (resetSubmit?.classList.contains("is-loading")) return;

    if (!validateFormAndFocus(resetForm)) {
      showBanner(resetBanner, "error", "Please enter a valid email address.");
      return;
    }

    const email = resetForm.resetEmail.value.trim();
    setButtonLoading(resetSubmit, true, "Sending...");

    try {
      await sendPasswordReset(email);
      const notice = `Password reset email sent to ${email}. Check your inbox to choose a new password.`;
      showBanner(resetBanner, "success", notice);
      showBanner(loginBanner, "success", notice);
      showToast({ title: "Reset Email Sent", message: email, variant: "success" });
    } catch (err) {
      showBanner(resetBanner, "error", mapAuthError(err));
    } finally {
      setButtonLoading(resetSubmit, false);
    }
  });
}

/**
 * Initializes Login, Customer Registration, and Forgot Password forms
 * backed by real Firebase Authentication and Cloud Firestore services.
 */
export function initAuthForms() {
  initPasswordToggles();

  const loginForm = document.getElementById("login-form");
  const loginBanner = document.getElementById("login-banner");
  if (loginForm) {
    attachFieldValidators(loginForm);
    initResetDialog(loginBanner);
    showLoginReasonBanner(loginBanner);

    const portalTabs = document.querySelectorAll("[data-portal-hint]");
    const portalSubtitle = document.getElementById("login-portal-subtitle");
    portalTabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        const mode = tab.dataset.portalHint;
        portalTabs.forEach((t) => t.setAttribute("aria-pressed", String(t === tab)));
        if (portalSubtitle) {
          portalSubtitle.textContent =
            mode === "team"
              ? "Authorized Chef, Cashier, and Super Master accounts are routed automatically via verified Firebase claims."
              : "Enter your registered email address and password.";
        }
      });
    });

    const submitBtn = document.getElementById("login-submit");

    loginForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (submitBtn?.classList.contains("is-loading")) return;

      if (!validateFormAndFocus(loginForm)) {
        showBanner(loginBanner, "error", "Please enter a valid email address and password.");
        return;
      }

      const email = loginForm.email.value.trim();
      const password = loginForm.password.value;
      const remember = Boolean(loginForm.remember?.checked);

      setButtonLoading(submitBtn, true, "Signing in...");

      try {
        const result = await loginWithEmail({ email, password, remember });
        const dest = result.targetPage || getDestinationUrl(result.verifiedRole);
        const displayName =
          result.employeeProfile?.fullName || result.profile?.fullName || email;
        const profileNotice = result.profileError && !result.hasVerifiedClaim
          ? " (Cloud Firestore profile sync is waiting on published security rules.)"
          : "";
        showBanner(
          loginBanner,
          "success",
          `Signed in as ${displayName}. Redirecting to your CafeOrbit workspace...${profileNotice}`
        );
        showToast({
          title: "Welcome to CafeOrbit",
          message: displayName,
          variant: "success",
        });
        setTimeout(() => {
          window.location.assign(dest);
        }, 700);
      } catch (err) {
        showBanner(loginBanner, "error", mapAuthError(err));
      } finally {
        setButtonLoading(submitBtn, false);
      }
    });
  }

  const registerForm = document.getElementById("register-form");
  const registerBanner = document.getElementById("register-banner");
  const recoveryWrap = document.getElementById("profile-recovery-wrap");
  const recoveryBtn = document.getElementById("retry-profile-btn");

  if (registerForm) {
    attachFieldValidators(registerForm);
    const submitBtn = document.getElementById("register-submit");
    let partialUser = null;
    let partialPayload = null;

    recoveryBtn?.addEventListener("click", async () => {
      if (!partialUser || recoveryBtn.classList.contains("is-loading")) return;
      setButtonLoading(recoveryBtn, true, "Retrying...");
      try {
        await recoverMissingCustomerProfile(partialUser, partialPayload || {});
        if (recoveryWrap) recoveryWrap.hidden = true;
        showBanner(
          registerBanner,
          "success",
          "Customer profile setup completed. Redirecting to your customer portal..."
        );
        setTimeout(() => {
          window.location.assign(resolveRolePage(USER_ROLES.USER));
        }, 700);
      } catch (err) {
        showBanner(registerBanner, "error", mapAuthError(err));
      } finally {
        setButtonLoading(recoveryBtn, false);
      }
    });

    registerForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (submitBtn?.classList.contains("is-loading")) return;

      if (!validateFormAndFocus(registerForm)) {
        showBanner(registerBanner, "error", "Please correct the highlighted fields to continue.");
        return;
      }

      const fullName = registerForm.fullName.value.trim();
      const email = registerForm.email.value.trim();
      const phone = registerForm.phone.value.trim();
      const password = registerForm.newPassword.value;

      setButtonLoading(submitBtn, true, "Creating account...");
      if (recoveryWrap) recoveryWrap.hidden = true;

      try {
        await registerCustomer({ fullName, email, phone, password });
        showBanner(
          registerBanner,
          "success",
          `Account created for ${fullName}! Redirecting to your customer portal...`
        );
        showToast({
          title: "Account Created",
          message: `Welcome to CafeOrbit, ${fullName}`,
          variant: "success",
        });
        setTimeout(() => {
          window.location.assign(resolveRolePage(USER_ROLES.USER));
        }, 800);
      } catch (err) {
        if (err?.code === "cafeorbit/partial-registration" && err.user) {
          partialUser = err.user;
          partialPayload = { fullName, phone };
          if (recoveryWrap) recoveryWrap.hidden = false;
        }
        showBanner(registerBanner, "error", mapAuthError(err));
      } finally {
        setButtonLoading(submitBtn, false);
      }
    });
  }
}
