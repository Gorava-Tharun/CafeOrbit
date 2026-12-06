/**
 * Reusable validation functions and accessible form state synchronization.
 * Syncs ARIA state (aria-invalid, aria-describedby, polite live region)
 * with native :user-invalid and provides a WeakMap fallback for older browsers.
 */

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const INDIAN_MOBILE_DIGITS_REGEX = /^(?:\+91|91|0)?[6-9]\d{9}$/;
const STRONG_PASSWORD_REGEX = /^(?=.*\d)(?=.*[a-z])(?=.*[A-Z])(?=.*[\W_]).{8,}$/;

/**
 * Validates standard email format beyond permissive browser type="email".
 * @param {string} value
 * @returns {boolean}
 */
export function validateEmailFormat(value) {
  return EMAIL_REGEX.test(String(value || "").trim());
}

/**
 * Validates Indian mobile numbers (10 digits starting with 6-9,
 * with optional +91, 91, or 0 prefix and spaces/hyphens).
 * @param {string} value
 * @returns {boolean}
 */
export function validateIndianMobile(value) {
  const normalized = String(value || "").replace(/[\s\-()]/g, "");
  return INDIAN_MOBILE_DIGITS_REGEX.test(normalized);
}

/**
 * Validates password strength (min 8 chars, upper, lower, number, special char).
 * @param {string} value
 * @returns {boolean}
 */
export function validatePasswordStrength(value) {
  return STRONG_PASSWORD_REGEX.test(String(value || ""));
}

/**
 * Validates that confirmation password matches the primary password.
 * @param {string} password
 * @param {string} confirmPassword
 * @returns {boolean}
 */
export function validatePasswordMatch(password, confirmPassword) {
  return Boolean(confirmPassword) && password === confirmPassword;
}

/**
 * Attaches reusable custom validity checks onto marked form fields.
 * @param {HTMLFormElement} form
 */
export function attachFieldValidators(form) {
  if (!form) return;

  form.querySelectorAll('input[type="email"]').forEach((input) => {
    const syncEmail = () => {
      const val = input.value.trim();
      if (!val) {
        input.setCustomValidity("");
        return;
      }
      input.setCustomValidity(
        validateEmailFormat(val) ? "" : "Enter a valid email address (e.g. you@example.com)."
      );
    };
    input.addEventListener("input", syncEmail);
    input.addEventListener("blur", syncEmail);
  });

  form.querySelectorAll('[data-validate="indian-mobile"]').forEach((input) => {
    const syncMobile = () => {
      const val = input.value.trim();
      if (!val) {
        input.setCustomValidity("");
        return;
      }
      input.setCustomValidity(
        validateIndianMobile(val)
          ? ""
          : "Enter a valid 10-digit Indian mobile number starting with 6–9 (e.g. +91 98765 43210)."
      );
    };
    input.addEventListener("input", syncMobile);
    input.addEventListener("blur", syncMobile);
  });

  form.querySelectorAll('[data-validate="strong-password"]').forEach((input) => {
    const syncPassword = () => {
      const val = input.value;
      if (!val) {
        input.setCustomValidity("");
        return;
      }
      input.setCustomValidity(
        validatePasswordStrength(val)
          ? ""
          : "Password must be at least 8 characters with uppercase, lowercase, number, and special character."
      );
    };
    input.addEventListener("input", syncPassword);
    input.addEventListener("blur", syncPassword);
  });

  form.querySelectorAll("[data-match-password]").forEach((confirmInput) => {
    const targetId = confirmInput.dataset.matchPassword;
    const primaryInput = targetId ? document.getElementById(targetId) : null;
    if (!primaryInput) return;

    const syncMatch = () => {
      if (!confirmInput.value) {
        confirmInput.setCustomValidity("");
        return;
      }
      confirmInput.setCustomValidity(
        validatePasswordMatch(primaryInput.value, confirmInput.value)
          ? ""
          : "Passwords must match."
      );
    };

    primaryInput.addEventListener("input", syncMatch);
    confirmInput.addEventListener("input", syncMatch);
    confirmInput.addEventListener("blur", syncMatch);
  });
}

function createLiveAnnouncer() {
  const existing = document.getElementById("orbit-form-announcer");
  if (existing) return existing;

  const announcer = document.createElement("div");
  announcer.id = "orbit-form-announcer";
  announcer.setAttribute("aria-live", "polite");
  announcer.classList.add("visually-hidden");
  document.body.append(announcer);
  return announcer;
}

function linkError(el, shown) {
  const errorId = el.dataset.error;
  if (!errorId) return;
  const ids = (el.getAttribute("aria-describedby") || "")
    .split(/\s+/)
    .filter((id) => id && id !== errorId);
  if (shown) ids.push(errorId);
  if (ids.length) {
    el.setAttribute("aria-describedby", ids.join(" "));
  } else {
    el.removeAttribute("aria-describedby");
  }
}

function spokenText(node) {
  const copy = node.cloneNode(true);
  copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
  copy.querySelectorAll('[role="img"][aria-label]').forEach((n) => {
    n.replaceWith(`${n.getAttribute("aria-label")}: `);
  });
  return copy.textContent.replace(/\s+/g, " ").trim();
}

function initUserInvalidFallback(root) {
  if (CSS.supports("selector(:user-invalid)")) return;

  const dirtyState = new WeakMap();

  const updateState = (input) => {
    const isValid = input.validity.valid;
    input.classList.toggle("user-invalid-fallback", !isValid);
    input.classList.toggle("user-valid-fallback", isValid);
    input.setAttribute("aria-invalid", isValid ? "false" : "true");
    linkError(input, !isValid);
  };

  const handleEvent = (event) => {
    const input = event.target;

    if (event.type === "reset") {
      const controls = input.elements || [];
      for (const control of controls) {
        dirtyState.delete(control);
        control.classList.remove("user-invalid-fallback", "user-valid-fallback");
        if (control.matches("input, select, textarea")) {
          control.setAttribute("aria-invalid", "false");
        }
        if (control.dataset?.error) linkError(control, false);
      }
      return;
    }

    if (!input.checkValidity) return;

    if (event.type === "invalid") {
      dirtyState.set(input, { hasInteracted: true, hasBlurred: true });
      updateState(input);
      return;
    }

    if (event.type === "input" || event.type === "change") {
      const state = dirtyState.get(input) || { hasInteracted: false, hasBlurred: false };
      state.hasInteracted = true;
      dirtyState.set(input, state);
      if (state.hasBlurred) updateState(input);
    } else if (event.type === "blur") {
      const state = dirtyState.get(input) || { hasInteracted: false, hasBlurred: false };
      state.hasBlurred = true;
      dirtyState.set(input, state);
      if (state.hasInteracted) updateState(input);
    }
  };

  root.addEventListener("blur", handleEvent, true);
  root.addEventListener("input", handleEvent);
  root.addEventListener("change", handleEvent);
  root.addEventListener("invalid", handleEvent, true);
  root.addEventListener("reset", handleEvent, true);
}

/**
 * Attaches accessible validation synchronization to all forms within `root`.
 * @param {Document|Element} [root=document]
 */
export function initAccessibleValidation(root = document) {
  const controls = root.querySelectorAll("input, select, textarea");
  if (!controls.length) return;

  initUserInvalidFallback(root);

  const supportsUserInvalid = CSS.supports("selector(:user-invalid)");
  const announcer = createLiveAnnouncer();
  const flagged = new WeakSet();
  const announced = new WeakSet();
  let announceTimer;
  let announcedField;

  const announceError = (el) => {
    const error = document.getElementById(el.dataset.error);
    if (!error) return;
    const label = el.labels?.[0] ? `${spokenText(el.labels[0])}: ` : "";
    clearTimeout(announceTimer);
    announcer.textContent = "";
    announcedField = el;
    announceTimer = setTimeout(() => {
      announcer.textContent = label + spokenText(error);
    }, 500);
  };

  const syncAria = (el, announce = false) => {
    if (!el.matches?.("input, select, textarea")) return;
    const invalid = supportsUserInvalid
      ? el.matches(":user-invalid")
      : el.classList.contains("user-invalid-fallback");

    if (invalid) {
      if (announce && !announced.has(el)) {
        announceError(el);
        announced.add(el);
      }
      el.setAttribute("aria-invalid", "true");
      linkError(el, true);
      flagged.add(el);
    } else if (flagged.has(el) || el.getAttribute("aria-invalid") !== "true") {
      el.setAttribute("aria-invalid", "false");
      linkError(el, false);
      flagged.delete(el);
      announced.delete(el);
      if (announcedField === el) {
        clearTimeout(announceTimer);
        announcer.textContent = "";
      }
    }
  };

  controls.forEach((el) => syncAria(el));

  root.addEventListener("blur", (e) => syncAria(e.target, true), true);
  root.addEventListener("input", (e) => {
    if (e.target.hasAttribute?.("aria-invalid")) syncAria(e.target);
  });
  root.addEventListener("change", (e) => syncAria(e.target, true), true);
  root.addEventListener(
    "invalid",
    (e) => {
      announced.add(e.target);
      syncAria(e.target);
    },
    true
  );
  root.addEventListener(
    "reset",
    (e) => {
      setTimeout(() => {
        if (e.target.elements) {
          [...e.target.elements].forEach((el) => syncAria(el));
        }
      });
    },
    true
  );
}

/**
 * Validates a form and routes keyboard focus to the first invalid control.
 * @param {HTMLFormElement} form
 * @returns {boolean}
 */
export function validateFormAndFocus(form) {
  const isValid = form.checkValidity();
  if (!isValid) {
    const firstInvalid = form.querySelector(":invalid");
    if (firstInvalid) {
      firstInvalid.focus();
    }
  }
  return isValid;
}
