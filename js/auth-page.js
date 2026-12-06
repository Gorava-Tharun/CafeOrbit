import { initNavbar } from "./components/navbar.js";
import { initThemeToggle } from "./components/theme-toggle.js";
import { initAuthForms } from "./components/auth-forms.js";
import { initAuthStateUI } from "./components/auth-state-ui.js";
import { initAccessibleValidation } from "./utils/validation.js";

document.addEventListener("DOMContentLoaded", () => {
  initNavbar();
  initThemeToggle();
  initAuthStateUI();
  initAccessibleValidation(document);
  initAuthForms();
});
