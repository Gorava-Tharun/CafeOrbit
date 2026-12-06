import { STORAGE_KEYS } from "../utils/constants.js";

/**
 * Three-state color scheme preference controller (System / Light / Dark).
 * Keeps <meta name="color-scheme"> and localStorage synchronized across tabs.
 */
export function initThemeToggle() {
  const meta = document.querySelector('meta[name="color-scheme"]');
  const buttons = document.querySelectorAll("[data-theme-value]");
  if (!meta || !buttons.length) return;

  const getStored = () => {
    try {
      const value = localStorage.getItem(STORAGE_KEYS.COLOR_SCHEME);
      return value === "light" || value === "dark" ? value : "system";
    } catch {
      return "system";
    }
  };

  const applyTheme = (mode) => {
    meta.content = mode === "light" || mode === "dark" ? mode : "light dark";
    buttons.forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.themeValue === mode));
    });
  };

  buttons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.themeValue || "system";
      try {
        if (next === "light" || next === "dark") {
          localStorage.setItem(STORAGE_KEYS.COLOR_SCHEME, next);
        } else {
          localStorage.removeItem(STORAGE_KEYS.COLOR_SCHEME);
        }
      } catch {
        // Storage unavailable; still apply in-memory for current session
      }
      applyTheme(next);
    });
  });

  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEYS.COLOR_SCHEME) {
      applyTheme(getStored());
    }
  });

  applyTheme(getStored());
}
