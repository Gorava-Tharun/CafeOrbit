import { USER_ROLES } from "../utils/constants.js";
import {
  canSafelyDeactivateOnly,
  computeCustomerDashboardMetrics,
  computeCustomerEngagement,
  filterAndSortCustomers,
} from "../utils/customer-validation.js";
import { formatINR, normalizeOrderStatus, toDateSafe } from "../utils/super-master-analytics.js";
import { attachFieldValidators, validateFormAndFocus } from "../utils/validation.js";
import {
  CUSTOMER_AUTH_ADMIN_BACKEND_URL,
  setCustomerAccountStatus,
  updateCustomerProfileByOwner,
} from "../services/customer-service.js";
import { showToast } from "./toast.js";

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

function formatDateTime(value) {
  const d = toDateSafe(value);
  if (!d) return "—";
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function showBanner(el, state, message) {
  if (!el) return;
  if (!message) {
    el.hidden = true;
    delete el.dataset.state;
    el.textContent = "";
    return;
  }
  el.hidden = false;
  el.dataset.state = state;
  el.textContent = message;
}

/**
 * Renders the Step 15 Customer Management System inside `#sm-view-customers`.
 */
export function renderCustomerManagementModule(
  container,
  { snapshot, loading, session, onRefresh }
) {
  if (!container) return;

  const isAuthorizedSuperMaster = Boolean(
    session?.isVerified &&
      session.hasVerifiedClaim &&
      session.role === USER_ROLES.SUPER_MASTER
  );

  const state = container._smCustState || {
    search: "",
    status: "all",
    date: "",
    sort: "newest",
    customers: [],
    orders: [],
    bills: [],
    payments: [],
    onRefresh,
  };

  const usersCol = snapshot?.collections?.users;
  const ordersCol = snapshot?.collections?.orders;
  const billsCol = snapshot?.collections?.bills;
  const payCol = snapshot?.collections?.payments;

  const rawUsers = usersCol?.ok ? usersCol.items : [];
  const rawCustomerDocs = rawUsers.filter((u) => !u?.role || u.role === USER_ROLES.USER);
  state.orders = ordersCol?.ok ? ordersCol.items : [];
  state.bills = billsCol?.ok ? billsCol.items : [];
  state.payments = payCol?.ok ? payCol.items : [];
  state.customers = rawCustomerDocs.map((doc) =>
    computeCustomerEngagement(doc, state.orders, state.bills, state.payments, {
      includePhone: isAuthorizedSuperMaster,
    })
  );
  state.onRefresh = onRefresh;
  container._smCustState = state;

  bindCustomerDialogsOnce(state);

  const metrics = computeCustomerDashboardMetrics(rawUsers, state.orders);

  // 1. Dashboard Overview Header & 4 Real-Firestore KPI Cards
  const headerCard = createEl("article", "card");
  headerCard.style.display = "grid";
  headerCard.style.gap = "var(--space-4)";

  const header = createEl("div", "card-header");
  header.style.marginBlockEnd = "0";
  const headerInfo = createEl("div");
  headerInfo.append(
    createEl("h2", "", "Customer Management"),
    createEl("p", "hint", "View registered CafeOrbit customers, real spending totals, order history, and account status.")
  );
  const actions = createEl("div", "sm-emp-actions");
  const refreshBtn = createEl("button", "btn btn-secondary btn-sm", "Refresh");
  refreshBtn.type = "button";
  refreshBtn.addEventListener("click", () => state.onRefresh?.(true));
  actions.append(refreshBtn);
  header.append(headerInfo, actions);

  const kpiGrid = createEl("div", "sm-kpi-grid");
  [
    ["Total Registered Customers", loading ? "..." : usersCol?.ok ? String(metrics.totalCustomers) : "Unavailable", "Firestore: users (role user)"],
    ["Active Customers", loading ? "..." : usersCol?.ok ? String(metrics.activeCustomers) : "Unavailable", "Active profile records"],
    ["New Customers (7d)", loading ? "..." : usersCol?.ok ? String(metrics.newCustomers) : "Unavailable", "Registered in past 7 days"],
    ["Customers with Orders", loading ? "..." : usersCol?.ok && ordersCol?.ok ? String(metrics.customersWithOrders) : "Unavailable", "Unique ordering customers"],
  ].forEach(([l, v, n]) => {
    const kpi = createEl("article", "kpi-card sm-kpi-card");
    kpi.append(
      createEl("span", "kpi-label", l),
      loading ? createEl("span", "sm-skeleton-block") : createEl("strong", "kpi-value", v),
      createEl("span", "kpi-delta", n)
    );
    kpiGrid.append(kpi);
  });

  if (!CUSTOMER_AUTH_ADMIN_BACKEND_URL) {
    const noteBanner = createEl("div", "form-banner");
    noteBanner.dataset.state = "warning";
    noteBanner.textContent =
      "Auth Governance Notice: Editing permitted customer profile fields and toggling Firestore `isActive` status updates `users/{uid}` directly. Revoking Firebase Authentication tokens immediately requires deploying the trusted Firebase Admin SDK backend.";
    headerCard.append(header, kpiGrid, noteBanner);
  } else {
    headerCard.append(header, kpiGrid);
  }

  // 2. Customer Directory Card
  const dirCard = createEl("article", "card");
  dirCard.style.display = "grid";
  dirCard.style.gap = "var(--space-4)";

  const dh = createEl("div", "card-header");
  dh.style.marginBlockEnd = "0";
  dh.append(
    createEl("h3", "", "Customer Directory"),
    createEl("span", "badge badge-neutral", "Firestore: users")
  );

  const toolbar = createEl("div", "sm-menu-toolbar");
  const searchInput = createEl("input", "input-control");
  searchInput.type = "search";
  searchInput.id = "sm-cust-search";
  searchInput.placeholder = "Search customer name, ID, or email...";
  searchInput.setAttribute("aria-label", "Search customers");
  searchInput.value = state.search;

  const statusSelect = createEl("select", "select-control");
  statusSelect.id = "sm-cust-status-filter";
  statusSelect.setAttribute("aria-label", "Filter customers by status");
  [
    ["all", "All Statuses"],
    ["active", "Active Only"],
    ["inactive", "Inactive Only"],
  ].forEach(([v, l]) => {
    const opt = createEl("option", "", l);
    opt.value = v;
    statusSelect.append(opt);
  });
  statusSelect.value = state.status;

  const dateInput = createEl("input", "input-control");
  dateInput.type = "date";
  dateInput.id = "sm-cust-date-filter";
  dateInput.setAttribute("aria-label", "Filter customers by registration date");
  dateInput.value = state.date;

  const sortSelect = createEl("select", "select-control");
  sortSelect.id = "sm-cust-sort";
  sortSelect.setAttribute("aria-label", "Sort customers");
  [
    ["newest", "Newest Registered"],
    ["oldest", "Oldest Registered"],
    ["orders-desc", "Most Orders"],
    ["spending-desc", "Highest Spending"],
  ].forEach(([v, l]) => {
    const opt = createEl("option", "", l);
    opt.value = v;
    sortSelect.append(opt);
  });
  sortSelect.value = state.sort;

  toolbar.append(searchInput, statusSelect, dateInput, sortSelect);
  const tableMount = createEl("div");

  const renderTable = () => {
    if (loading) {
      tableMount.replaceChildren(createEl("p", "hint", "Loading registered customers from Cloud Firestore..."));
      return;
    }
    if (!usersCol?.ok) {
      tableMount.replaceChildren(
        createEl("div", "sm-chart-empty", usersCol?.error?.message || "Unable to load customers.")
      );
      return;
    }

    const filtered = filterAndSortCustomers(state.customers, state);
    if (filtered.length === 0) {
      const emptyBox = createEl("div", "sm-chart-empty");
      emptyBox.append(
        createEl("strong", "", state.customers.length === 0 ? "No Customers Registered in Firestore Yet" : "No Matching Customers"),
        createEl(
          "span",
          "",
          state.customers.length === 0
            ? "Customer profiles created during self-registration (`users`) will appear here automatically."
            : "Adjust your search, status, or registration date filter."
        )
      );
      tableMount.replaceChildren(emptyBox);
      return;
    }

    const wrapper = createEl("div", "table-wrapper");
    wrapper.tabIndex = 0;
    wrapper.setAttribute("role", "region");
    wrapper.setAttribute("aria-label", "Customer Directory Table");

    const table = createEl("table", "orbit-table");
    table.append(createEl("caption", "", `Customers (${filtered.length} of ${state.customers.length})`));

    const thead = createEl("thead");
    const hr = createEl("tr");
    [
      "Customer ID",
      "Customer Name",
      "Email Address",
      "Phone Number",
      "Registration Date",
      "Account Status",
      "Total Orders",
      "Total Spending",
      "Actions",
    ].forEach((col) => {
      const th = createEl("th", "", col);
      th.scope = "col";
      hr.append(th);
    });
    thead.append(hr);

    const tbody = createEl("tbody");
    filtered.forEach((cust) => {
      const tr = createEl("tr");
      const idTh = createEl("th", "", cust.uid.slice(0, 12));
      idTh.scope = "row";
      idTh.title = cust.uid;

      const nameTd = createEl("td", "", cust.fullName);
      nameTd.dataset.label = "Customer Name";
      const emailTd = createEl("td", "", cust.email || "—");
      emailTd.dataset.label = "Email Address";
      const phoneTd = createEl("td", "", cust.phone);
      phoneTd.dataset.label = "Phone Number";
      const dateTd = createEl("td", "", formatDateTime(cust.createdAt));
      dateTd.dataset.label = "Registration Date";

      const stTd = createEl("td");
      stTd.dataset.label = "Account Status";
      stTd.append(
        createEl("span", cust.isActive ? "badge badge-success" : "badge badge-neutral", cust.isActive ? "Active" : "Inactive")
      );

      const ordTd = createEl("td", "", String(cust.totalOrders));
      ordTd.dataset.label = "Total Orders";
      const spendTd = createEl("td", "", formatINR(cust.totalSpending));
      spendTd.dataset.label = "Total Spending";

      const actTd = createEl("td");
      actTd.dataset.label = "Actions";
      const wrap = createEl("div", "sm-emp-actions");

      const viewBtn = createEl("button", "btn btn-secondary btn-sm", "View Profile");
      viewBtn.type = "button";
      viewBtn.addEventListener("click", () => openCustomerProfileDialog(cust, state));

      const editBtn = createEl("button", "btn btn-ghost btn-sm", "Edit");
      editBtn.type = "button";
      editBtn.addEventListener("click", () => openCustomerEditDialog(cust));

      wrap.append(viewBtn, editBtn);
      actTd.append(wrap);

      tr.append(idTh, nameTd, emailTd, phoneTd, dateTd, stTd, ordTd, spendTd, actTd);
      tbody.append(tr);
    });

    table.append(thead, tbody);
    wrapper.append(table);
    tableMount.replaceChildren(wrapper);
  };

  searchInput.addEventListener("input", () => {
    state.search = searchInput.value;
    renderTable();
  });
  statusSelect.addEventListener("change", () => {
    state.status = statusSelect.value;
    renderTable();
  });
  dateInput.addEventListener("change", () => {
    state.date = dateInput.value;
    renderTable();
  });
  sortSelect.addEventListener("change", () => {
    state.sort = sortSelect.value;
    renderTable();
  });

  renderTable();
  dirCard.append(dh, toolbar, tableMount);
  container.replaceChildren(headerCard, dirCard);
}

function openCustomerProfileDialog(cust, state) {
  const dialog = document.getElementById("sm-customer-profile-dialog");
  const body = document.getElementById("sm-cust-profile-body");
  if (!dialog || !body) return;

  const grid = createEl("div", "sm-emp-profile-grid");
  grid.style.marginBlock = "0";
  [
    ["Full Name", cust.fullName],
    ["Customer UID", cust.uid],
    ["Email Address", cust.email || "—"],
    ["Phone Number", cust.phone],
    ["Registration Date", formatDateTime(cust.createdAt)],
    ["Account Status", cust.isActive ? "Active" : "Inactive"],
    ["Total Orders", String(cust.totalOrders)],
    ["Completed Orders", String(cust.completedOrdersCount)],
    ["Verified Spending", formatINR(cust.totalSpending)],
  ].forEach(([l, v]) => {
    const box = createEl("div", "sm-module-fact");
    box.append(createEl("span", "", l), createEl("strong", "", v));
    grid.append(box);
  });

  const sections = [grid];
  if (cust.notes) {
    sections.push(createEl("p", "hint", `Internal Owner Notes: ${cust.notes}`));
  }

  // Order History
  const ordSec = createEl("div");
  ordSec.style.display = "grid";
  ordSec.style.gap = "var(--space-2)";
  ordSec.append(createEl("h4", "", `Order History (${cust.orders.length})`));
  if (cust.orders.length === 0) {
    ordSec.append(createEl("p", "hint", "No orders placed by this customer yet."));
  } else {
    const list = createEl("div", "notification-list");
    cust.orders.slice(0, 6).forEach((o) => {
      const row = createEl("div", "notification-item");
      row.append(
        createEl("strong", "", `${o.orderNumber || o.id} · ${normalizeOrderStatus(o.status).toUpperCase()}`),
        createEl("span", "", `${formatINR(o.totalAmount || 0)} · ${formatDateTime(o.createdAt)}`)
      );
      list.append(row);
    });
    ordSec.append(list);
  }
  sections.push(ordSec);

  // Bill & Payment History
  const bpSec = createEl("div", "form-grid-2");
  const billsBox = createEl("div");
  billsBox.style.display = "grid";
  billsBox.style.gap = "var(--space-2)";
  billsBox.append(createEl("h4", "", `Bill History (${cust.bills.length})`));
  if (cust.bills.length === 0) {
    billsBox.append(createEl("p", "hint", "No bills recorded."));
  } else {
    const bl = createEl("div", "notification-list");
    cust.bills.slice(0, 4).forEach((b) => {
      const row = createEl("div", "notification-item");
      row.append(
        createEl("strong", "", `${b.billNumber} · ${formatINR(b.finalPayableAmount)}`),
        createEl("span", "", `Status: ${b.paymentStatus.toUpperCase()}`)
      );
      bl.append(row);
    });
    billsBox.append(bl);
  }

  const payBox = createEl("div");
  payBox.style.display = "grid";
  payBox.style.gap = "var(--space-2)";
  payBox.append(createEl("h4", "", `Payment History (${cust.payments.length})`));
  if (cust.payments.length === 0) {
    payBox.append(createEl("p", "hint", "No payment records."));
  } else {
    const pl = createEl("div", "notification-list");
    cust.payments.slice(0, 4).forEach((p) => {
      const row = createEl("div", "notification-item");
      row.append(
        createEl("strong", "", `${p.paymentId} · ${formatINR(p.amount)}`),
        createEl("span", "", `${p.method.toUpperCase()} · ${p.statusMeta.label}`)
      );
      pl.append(row);
    });
    payBox.append(pl);
  }
  bpSec.append(billsBox, payBox);
  sections.push(bpSec);

  // Recent Activity
  const actSec = createEl("div");
  actSec.style.display = "grid";
  actSec.style.gap = "var(--space-2)";
  actSec.append(createEl("h4", "", "Recent Activity"));
  if (cust.recentActivity.length === 0) {
    actSec.append(createEl("p", "hint", "No recent activity logged."));
  } else {
    const al = createEl("div", "notification-list");
    cust.recentActivity.forEach((ev) => {
      const row = createEl("div", "notification-item");
      row.append(createEl("strong", "", ev.summary), createEl("span", "", formatDateTime(ev.timestamp)));
      al.append(row);
    });
    actSec.append(al);
  }
  sections.push(actSec);

  if (canSafelyDeactivateOnly(cust)) {
    sections.push(
      createEl(
        "p",
        "hint",
        "Data Integrity Policy: Customer accounts linked to orders, bills, or payments are never deleted—use Deactivate instead."
      )
    );
  }

  const actions = createEl("div", "dialog-actions");
  const closeBtn = createEl("button", "btn btn-ghost btn-sm", "Close");
  closeBtn.type = "button";
  closeBtn.addEventListener("click", () => dialog.close());

  const editBtn = createEl("button", "btn btn-secondary btn-sm", "Edit Profile");
  editBtn.type = "button";
  editBtn.addEventListener("click", () => {
    dialog.close();
    openCustomerEditDialog(cust);
  });

  const toggleBtn = createEl(
    "button",
    "btn btn-primary btn-sm",
    cust.isActive ? "Deactivate Account" : "Activate Account"
  );
  toggleBtn.type = "button";
  toggleBtn.addEventListener("click", async () => {
    toggleBtn.disabled = true;
    try {
      await setCustomerAccountStatus(cust.uid, !cust.isActive);
      dialog.close();
      showToast({
        title: cust.isActive ? "Customer Deactivated" : "Customer Activated",
        message: `${cust.fullName} profile updated in Cloud Firestore.`,
        variant: "success",
      });
      await state.onRefresh?.(false);
    } catch (err) {
      showToast({
        title: "Status Update Failed",
        message: err?.message || "Unable to update customer status.",
        variant: "error",
      });
    } finally {
      toggleBtn.disabled = false;
    }
  });

  actions.append(closeBtn, editBtn, toggleBtn);
  sections.push(actions);
  body.replaceChildren(...sections);
  dialog.showModal();
}

function openCustomerEditDialog(cust) {
  const dialog = document.getElementById("sm-customer-edit-dialog");
  const form = document.getElementById("sm-cust-edit-form");
  const banner = document.getElementById("sm-cust-edit-banner");
  if (!dialog || !form) return;

  form.reset();
  showBanner(banner, "", "");
  document.getElementById("cust-edit-uid").value = cust.uid;
  document.getElementById("cust-edit-name").value = cust.fullName || "";
  document.getElementById("cust-edit-email").value = cust.email || "";
  document.getElementById("cust-edit-phone").value = cust.phone === "Restricted" ? "" : cust.phone || "";
  document.getElementById("cust-edit-notes").value = cust.notes || "";
  dialog.showModal();
}

function bindCustomerDialogsOnce(sharedState) {
  const editDialog = document.getElementById("sm-customer-edit-dialog");
  if (!editDialog || editDialog.dataset.bound === "true") return;
  editDialog.dataset.bound = "true";

  document.querySelectorAll("[data-close-cust-dialog]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById(btn.dataset.closeCustDialog)?.close();
    });
  });

  const form = document.getElementById("sm-cust-edit-form");
  const banner = document.getElementById("sm-cust-edit-banner");
  const submitBtn = document.getElementById("sm-cust-edit-submit");

  if (form) {
    attachFieldValidators(form);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (submitBtn?.disabled) return;
      if (!validateFormAndFocus(form)) {
        showBanner(banner, "error", "Enter valid customer name and Indian mobile number.");
        return;
      }

      const uid = form.uid.value;
      const input = {
        fullName: form.fullName.value,
        phone: form.phone.value,
        notes: form.notes.value,
      };

      if (submitBtn) submitBtn.disabled = true;
      try {
        await updateCustomerProfileByOwner(uid, input);
        editDialog.close();
        showToast({
          title: "Customer Profile Updated",
          message: `Saved changes for ${input.fullName}.`,
          variant: "success",
        });
        await sharedState.onRefresh?.(false);
      } catch (err) {
        showBanner(banner, "error", err?.message || "Unable to update customer profile.");
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }
}
