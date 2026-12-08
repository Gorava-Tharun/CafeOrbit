import { initNavbar } from "./components/navbar.js";
import { initThemeToggle } from "./components/theme-toggle.js";
import { initAuthStateUI } from "./components/auth-state-ui.js";
import { initMenuFilter } from "./components/menu-filter.js";
import { createCartManager } from "./components/cart.js";
import { initBrowseHistoryTabs, initMenuCatalog } from "./components/menu-catalog.js";
import { initContactForm } from "./components/contact-form.js";
import { initStorefrontSettings } from "./components/storefront-settings.js";
import { observeAuthState } from "./services/auth-service.js";
import { loadCustomerCheckoutPricing } from "./services/cafe-settings-service.js";
import { subscribeToRoleOrders } from "./services/order-service.js";
import { USER_ROLES } from "./utils/constants.js";
import { createEl, formatDateTime } from "./utils/dom-helpers.js";
import { formatINR } from "./utils/super-master-analytics.js";
import { initAccessibleValidation } from "./utils/validation.js";

function renderStorefrontOrderHistory(mountEl, badgeEl, orders = []) {
  if (badgeEl) badgeEl.textContent = String(orders.length);
  if (!mountEl) return;

  if (orders.length === 0) {
    const empty = createEl("div");
    empty.style.display = "grid";
    empty.style.gap = "0.5rem";
    empty.append(
      createEl("h3", "", "No Orders Placed Yet"),
      createEl("p", "hint", "Add items from Browse & Order and place an order to see live kitchen tracking here.")
    );
    mountEl.replaceChildren(empty);
    return;
  }

  const head = createEl("div", "card-header");
  head.style.marginBlockEnd = "0";
  const portalLink = createEl("a", "btn btn-primary btn-sm", "Open Full Customer Portal");
  portalLink.href = "user.html#order-history";
  head.append(createEl("h3", "", `Recent Orders (${orders.length})`), portalLink);

  const list = createEl("div", "notification-list");
  orders.slice(0, 6).forEach((ord) => {
    const row = createEl("div", "notification-item");
    row.style.display = "flex";
    row.style.justifyContent = "space-between";
    row.style.alignItems = "center";
    row.style.flexWrap = "wrap";
    row.style.gap = "0.5rem";
    const left = createEl("div");
    const svc = ord.tableNumber ? `${ord.orderType} (${ord.tableNumber})` : ord.orderType;
    left.append(
      createEl("strong", "", `${ord.orderNumber} · ${formatINR(ord.totalAmount)}`),
      createEl("div", "hint", `${svc} · ${ord.itemsSummary} · ${formatDateTime(ord.createdAt)}`)
    );
    const badge = createEl("span", `badge ${ord.orderStatusMeta.badgeClass}`, ord.orderStatusMeta.label);
    row.append(left, badge);
    list.append(row);
  });

  mountEl.replaceChildren(head, list);
}

document.addEventListener("DOMContentLoaded", () => {
  initNavbar();
  initThemeToggle();
  initAuthStateUI();

  const isDashboardPage = Boolean(document.getElementById("dashboard-sidebar"));

  if (!isDashboardPage && document.getElementById("full-menu-grid")) {
    initMenuFilter();
    const cart = createCartManager({
      onOrderPlaced: () => {
        cart.closeDrawer?.();
      },
    });
    initMenuCatalog(cart);
    initStorefrontSettings(cart);
    initBrowseHistoryTabs();

    const historyMount = document.getElementById("storefront-history-root");
    const historyBadge = document.getElementById("storefront-order-count-badge");
    let unsubOrders = null;

    observeAuthState(async (session) => {
      if (typeof unsubOrders === "function") {
        unsubOrders();
        unsubOrders = null;
      }
      if (!session?.isVerified || !session.user) {
        cart.setCheckoutPricing(null);
        if (historyBadge) historyBadge.textContent = "0";
        return;
      }

      loadCustomerCheckoutPricing()
        .then((pricing) => cart.setCheckoutPricing(pricing))
        .catch(() => {});

      try {
        unsubOrders = await subscribeToRoleOrders({
          role: USER_ROLES.USER,
          uid: session.user.uid,
          onUpdate: (orders) => renderStorefrontOrderHistory(historyMount, historyBadge, orders),
          onError: () => {},
        });
      } catch {
        // Safe fallback when user has no active Firestore orders rule access
      }
    });
  }

  initAccessibleValidation(document);
  initContactForm();

  // Lazily load dashboard shell modules only on protected dashboard pages
  if (isDashboardPage) {
    import("./components/dashboard-shell.js").then(({ initDashboardShell }) => {
      initDashboardShell();
    });
  }
});
