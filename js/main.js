import { initNavbar } from "./components/navbar.js";
import { initThemeToggle } from "./components/theme-toggle.js";
import { initAuthStateUI } from "./components/auth-state-ui.js";
import { initMenuFilter } from "./components/menu-filter.js";
import { createCartManager } from "./components/cart.js";
import { initMenuCatalog } from "./components/menu-catalog.js";
import { initContactForm } from "./components/contact-form.js";
import { initDashboardShell } from "./components/dashboard-shell.js";
import { initStorefrontSettings } from "./components/storefront-settings.js";
import { initAccessibleValidation } from "./utils/validation.js";

document.addEventListener("DOMContentLoaded", () => {
  initNavbar();
  initThemeToggle();
  initAuthStateUI();
  initMenuFilter();
  const cart = createCartManager();
  initMenuCatalog(cart);
  initStorefrontSettings(cart);
  initAccessibleValidation(document);
  initContactForm();
  initDashboardShell();
});
