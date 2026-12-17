import { USER_ROLES } from "../utils/constants.js";
import { canAccessRoleRoute, resolveRolePage } from "../utils/role-routing.js";
import { enforceProtectedDashboardAccess } from "../utils/auth-guard.js";
import { logoutCurrentUser } from "../services/auth-service.js";
import { showToast } from "./toast.js";

const ROLE_SHELLS = Object.freeze({
  [USER_ROLES.SUPER_MASTER]: {
    badge: "Verified Role: Super Master",
    title: "Super Master Workspace",
    subtitle: "Owner Command Layout (/super-master)",
    avatarFallback: "SM",
    kpis: [
      ["Layout Slot 01", "Revenue Slot", "Protected slot for daily gross & net sales"],
      ["Layout Slot 02", "Orders Slot", "Protected slot for total order volume"],
      ["Layout Slot 03", "Catalog Slot", "Protected slot for active menu items"],
      ["Layout Slot 04", "Staff Slot", "Protected slot for employee claim management"],
    ],
  },
  [USER_ROLES.CHEF]: {
    badge: "Verified Role: Chef",
    title: "Chef Kitchen Workspace",
    subtitle: "Kitchen Management Layout (/chef)",
    avatarFallback: "CH",
    kpis: [
      ["Layout Slot 01", "Queue Slot", "Protected slot for incoming KOT tickets"],
      ["Layout Slot 02", "Prep Slot", "Protected slot for average prep time"],
      ["Layout Slot 03", "Station Slot", "Protected slot for espresso & kitchen load"],
      ["Layout Slot 04", "Stock Slot", "Protected slot for 86'd ingredient alerts"],
    ],
  },
  [USER_ROLES.CASHIER]: {
    badge: "Verified Role: Cashier",
    title: "Cashier Billing Workspace",
    subtitle: "Billing Management Layout (/cashier)",
    avatarFallback: "CA",
    kpis: [
      ["Layout Slot 01", "Register Slot", "Protected slot for open counter shift"],
      ["Layout Slot 02", "Pending Tabs", "Protected slot for unsettled table checks"],
      ["Layout Slot 03", "Receipts Slot", "Protected slot for settled bills today"],
      ["Layout Slot 04", "Payment Mix", "Protected slot for cash, card & UPI split"],
    ],
  },
  [USER_ROLES.USER]: {
    badge: "Verified Role: Customer",
    title: "Customer Ordering Workspace",
    subtitle: "Customer Portal Layout (/user)",
    avatarFallback: "CU",
    kpis: [
      ["Layout Slot 01", "Account Status", "Authenticated via Firebase Email/Password"],
      ["Layout Slot 02", "Cart Preview", "Browse menu & build temporary orders"],
      ["Layout Slot 03", "Order Tracker", "Future live order status tracking slot"],
      ["Layout Slot 04", "Order History", "Future past receipts & favorites slot"],
    ],
  },
});

function getInitials(name, fallback) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return fallback;
  return parts.slice(0, 2).map((p) => p[0].toUpperCase()).join("");
}

/**
 * Initializes the protected dashboard shell after `enforceProtectedDashboardAccess()`
 * verifies Firebase Authentication and role authorization.
 */
export async function initDashboardShell() {
  const sidebar = document.getElementById("dashboard-sidebar");
  if (!sidebar) return;

  const access = await enforceProtectedDashboardAccess();
  if (!access) return;

  const { session, requiredRole } = access;
  const config = ROLE_SHELLS[requiredRole] || ROLE_SHELLS[USER_ROLES.USER];

  const backdrop = document.getElementById("sidebar-backdrop");
  const openBtn = document.getElementById("sidebar-open-btn");
  const closeBtn = document.getElementById("sidebar-close-btn");

  const setDrawerOpen = (open) => {
    sidebar.classList.toggle("is-open", open);
    if (backdrop) backdrop.toggleAttribute("hidden", !open);
    if (openBtn) openBtn.setAttribute("aria-expanded", String(open));
    if (open && closeBtn) closeBtn.focus();
  };

  openBtn?.addEventListener("click", () => setDrawerOpen(true));
  closeBtn?.addEventListener("click", () => {
    setDrawerOpen(false);
    openBtn?.focus();
  });
  backdrop?.addEventListener("click", () => setDrawerOpen(false));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && sidebar.classList.contains("is-open")) {
      setDrawerOpen(false);
      openBtn?.focus();
    }
  });

  const setText = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  };

  const displayName =
    session.employeeProfile?.fullName ||
    session.profile?.fullName ||
    session.user.displayName ||
    session.user.email ||
    "CafeOrbit User";

  setText("sidebar-role-badge", config.badge);
  setText("dash-heading", config.title);
  setText("foundation-subtitle", config.subtitle);
  setText("profile-avatar", getInitials(displayName, config.avatarFallback));
  setText("profile-name", displayName);
  setText("profile-role", session.user.email || session.role);

  config.kpis.forEach(([label, val, note], idx) => {
    const n = idx + 1;
    setText(`kpi-label-${n}`, label);
    setText(`kpi-val-${n}`, val);
    setText(`kpi-note-${n}`, note);
  });

  // Hide unauthorized role links in the sidebar (route guard still enforces on direct access)
  document.querySelectorAll("[data-role-switch]").forEach((link) => {
    const targetRole = link.dataset.roleSwitch;
    const allowed = canAccessRoleRoute(session, targetRole);
    const listItem = link.closest("li");
    if (listItem) listItem.hidden = !allowed;

    if (targetRole === requiredRole) {
      link.setAttribute("aria-current", "page");
    } else {
      link.removeAttribute("aria-current");
    }

    if (allowed) {
      link.setAttribute("href", resolveRolePage(targetRole));
    }
  });

  document.querySelectorAll("[data-dashboard-logout]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      await logoutCurrentUser();
      window.location.assign("login.html");
    });
  });

  document.getElementById("demo-toast-btn")?.addEventListener("click", () => {
    showToast({
      title: "Protected Session Active",
      message: `Signed in as ${displayName} (${session.role}).`,
      variant: "success",
    });
  });

  const modal = document.getElementById("foundation-modal");
  document.getElementById("demo-modal-btn")?.addEventListener("click", () => {
    modal?.showModal();
  });
  modal?.querySelectorAll("[data-close-foundation-modal]").forEach((btn) => {
    btn.addEventListener("click", () => modal.close());
  });

  if (requiredRole === USER_ROLES.SUPER_MASTER && document.getElementById("sm-section-nav")) {
    const { initSuperMasterDashboard } = await import("./super-master-dashboard.js");
    await initSuperMasterDashboard(access);
  } else {
    const { initRoleWorkspace } = await import("./role-workspaces.js");
    await initRoleWorkspace(access);
  }
}
