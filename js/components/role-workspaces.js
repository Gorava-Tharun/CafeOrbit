import { subscribeToRoleOrders, updateOrderStatusRecord } from "../services/order-service.js";
import { subscribeToRoleBills } from "../services/billing-service.js";
import { subscribeToRolePayments } from "../services/payment-service.js";
import { subscribeToRoleNotifications } from "../services/notification-service.js";
import { loadCustomerCheckoutPricing } from "../services/cafe-settings-service.js";
import { updateOwnCustomerProfile } from "../services/customer-service.js";
import { describeFirestoreError } from "../services/super-master-service.js";
import { USER_ROLES } from "../utils/constants.js";
import { formatINR, toDateSafe } from "../utils/super-master-analytics.js";
import { createEl, createPaginationBar, formatDateTime, paginateList, showBanner } from "../utils/dom-helpers.js";
import { renderBillingManagementModule, openPrintableBillModal } from "./billing-management.js";
import { renderPaymentManagementModule } from "./payment-management.js";
import { renderRoleNotificationCenter } from "./notification-management.js";
import { initCashierPosTerminal } from "./pos-terminal.js";
import { createCartManager } from "./cart.js";
import { initBrowseHistoryTabs, initMenuCatalog } from "./menu-catalog.js";
import { initStorefrontSettings } from "./storefront-settings.js";
import { showToast } from "./toast.js";

function sortNewest(list) {
  return [...list].sort(
    (a, b) => (toDateSafe(b.createdAt)?.getTime() || 0) - (toDateSafe(a.createdAt)?.getTime() || 0)
  );
}

async function attachRoleNotifications({ inboxMountEl, role, uid, roleLabel }) {
  const countEl = document.getElementById("role-notif-count");
  const popoverListEl = document.getElementById("role-notif-popover-list");
  const notifState = {
    notifications: [],
    loading: true,
    error: null,
    unreadOnly: false,
  };

  const renderNotifs = () => {
    renderRoleNotificationCenter({
      countEl,
      popoverListEl,
      inboxMountEl,
      notifications: notifState.notifications,
      loading: notifState.loading,
      error: notifState.error,
      uid,
      roleLabel,
      unreadOnly: notifState.unreadOnly,
      onToggleUnreadOnly: () => {
        notifState.unreadOnly = !notifState.unreadOnly;
        renderNotifs();
      },
      onAfterRead: () => renderNotifs(),
    });
  };

  renderNotifs();
  await subscribeToRoleNotifications({
    role,
    uid,
    onUpdate: (items) => {
      notifState.loading = false;
      notifState.error = null;
      notifState.notifications = items;
      renderNotifs();
    },
    onError: (err) => {
      notifState.loading = false;
      notifState.error = err;
      renderNotifs();
    },
  });
}

/**
 * Initializes live Firestore-connected workspaces for:
 * - Customer (`user.html`): Own Orders & Own Bills
 * - Chef (`chef.html`): Accepted / Preparing / Ready Kitchen Queue
 * - Cashier (`cashier.html`): Ready/Pending Order Actions + Counter Billing Desk
 */
export async function initRoleWorkspace(access) {
  if (!access?.session?.user) return;
  const { session, requiredRole } = access;
  const uid = session.user.uid;

  if (requiredRole === USER_ROLES.USER) {
    const mount = document.getElementById("customer-workspace-root");
    if (!mount) return;
    await initCustomerWorkspace(mount, session);
  } else if (requiredRole === USER_ROLES.CHEF) {
    const mount = document.getElementById("chef-workspace-root");
    if (!mount) return;
    await initChefWorkspace(mount, uid);
  } else if (requiredRole === USER_ROLES.CASHIER) {
    const mount = document.getElementById("cashier-workspace-root");
    if (!mount) return;
    await initCashierWorkspace(mount, session);
  }
}

const CUSTOMER_TRACKER_STEPS = [
  { key: "pending", label: "Pending" },
  { key: "accepted", label: "Accepted" },
  { key: "preparing", label: "Preparing" },
  { key: "ready", label: "Ready" },
  { key: "completed", label: "Completed" },
];

async function initCustomerWorkspace(mount, session) {
  const uid = session.user.uid;
  const state = {
    ordersLoading: true,
    billsLoading: true,
    paymentsLoading: true,
    orders: [],
    bills: [],
    payments: [],
    ordersPage: 1,
    ordersError: null,
    billsError: null,
    paymentsError: null,
    profileName: session.profile?.fullName || session.user.displayName || "",
    profilePhone: session.profile?.phone || "",
    profileBanner: { type: "", msg: "" },
    savingProfile: false,
  };

  const tabsCtrl = initBrowseHistoryTabs({
    initialTab: window.location.hash === "#order-history" ? "history" : "browse",
  });
  const countBadgeEl = document.getElementById("customer-order-count-badge");

  if (document.getElementById("full-menu-grid")) {
    const cart = createCartManager({
      onOrderPlaced: () => {
        cart.closeDrawer?.();
      },
    });
    initMenuCatalog(cart);
    initStorefrontSettings(cart);
    loadCustomerCheckoutPricing()
      .then((pricing) => cart.setCheckoutPricing(pricing))
      .catch(() => {});
  }

  const notifMount = createEl("div");
  const dataMount = createEl("div");
  dataMount.style.display = "grid";
  dataMount.style.gap = "var(--space-5)";
  mount.replaceChildren(dataMount, notifMount);

  const render = () => {
    const sortedOrders = sortNewest(state.orders);
    if (countBadgeEl) {
      countBadgeEl.textContent = String(sortedOrders.length);
    }
    const activeOrder = sortedOrders.find(
      (o) => o.orderStatus !== "completed" && o.orderStatus !== "cancelled"
    );

    const trackerCard = createEl("section", "card");
    trackerCard.style.display = "grid";
    trackerCard.style.gap = "var(--space-3)";
    const thHead = createEl("div", "card-header");
    thHead.style.marginBlockEnd = "0";
    thHead.append(
      createEl("h2", "", "Live Active Order Tracker"),
      createEl(
        "span",
        `badge ${activeOrder ? activeOrder.orderStatusMeta.badgeClass : "badge-neutral"}`,
        activeOrder ? `${activeOrder.orderNumber} · ${activeOrder.orderStatusMeta.label}` : "No Active Order"
      )
    );
    trackerCard.append(thHead);

    if (state.ordersLoading) {
      trackerCard.append(createEl("p", "hint", "Checking Cloud Firestore for active orders..."));
    } else if (!activeOrder) {
      trackerCard.append(
        createEl("p", "hint", "When you place an order from the menu, live kitchen and counter milestones appear here.")
      );
    } else {
      const meta = createEl(
        "p",
        "hint",
        `${activeOrder.tableNumber ? `${activeOrder.orderType} (${activeOrder.tableNumber})` : activeOrder.orderType} · ${activeOrder.itemsSummary} · Total ${formatINR(activeOrder.totalAmount)}`
      );
      const stepper = createEl("div", "order-stepper");
      const activeIdx = CUSTOMER_TRACKER_STEPS.findIndex((s) => s.key === activeOrder.orderStatus);
      CUSTOMER_TRACKER_STEPS.forEach((step, idx) => {
        const cls =
          idx < activeIdx
            ? "order-step is-done"
            : idx === activeIdx
              ? "order-step is-active"
              : "order-step";
        stepper.append(createEl("div", cls, step.label));
      });
      trackerCard.append(meta, stepper);
    }

    const ordersCard = createEl("section", "card");
    ordersCard.style.display = "grid";
    ordersCard.style.gap = "var(--space-3)";
    const oh = createEl("div", "card-header");
    oh.style.marginBlockEnd = "0";
    const browseBtn = createEl("button", "btn btn-primary btn-sm", "Browse Menu");
    browseBtn.type = "button";
    browseBtn.addEventListener("click", () => tabsCtrl?.activate("browse"));
    oh.append(createEl("h2", "", "My Orders & History"), browseBtn);
    ordersCard.append(oh);

    if (state.ordersLoading) {
      ordersCard.append(createEl("p", "hint", "Loading your orders from Cloud Firestore..."));
    } else if (state.ordersError) {
      ordersCard.append(
        createEl("div", "sm-chart-empty", describeFirestoreError(state.ordersError))
      );
    } else if (sortedOrders.length === 0) {
      const empty = createEl("div", "sm-chart-empty");
      empty.append(
        createEl("strong", "", "No Orders Yet"),
        createEl("span", "", "Items you place from the CafeOrbit menu will appear here with live status updates.")
      );
      ordersCard.append(empty);
    } else {
      const pageData = paginateList(sortedOrders, state.ordersPage, 6);
      state.ordersPage = pageData.page;

      const wrap = createEl("div", "table-wrapper");
      const table = createEl("table", "orbit-table");
      const thead = createEl("thead");
      const hr = createEl("tr");
      ["Order ID", "Service / Table", "Items", "Total", "Payment", "Status", "Date"].forEach((c) => {
        const th = createEl("th", "", c);
        th.scope = "col";
        hr.append(th);
      });
      thead.append(hr);

      const tbody = createEl("tbody");
      pageData.slice.forEach((ord) => {
        const tr = createEl("tr");
        const th = createEl("th", "", ord.orderNumber);
        th.scope = "row";
        const svcText = ord.tableNumber ? `${ord.orderType} (${ord.tableNumber})` : ord.orderType;
        const svcTd = createEl("td", "", svcText);
        svcTd.dataset.label = "Service / Table";
        const itemsTd = createEl("td", "", ord.itemsSummary);
        itemsTd.dataset.label = "Items";
        const totTd = createEl("td", "", formatINR(ord.totalAmount));
        totTd.dataset.label = "Total";
        const payTd = createEl("td");
        payTd.dataset.label = "Payment";
        payTd.append(createEl("span", `badge ${ord.paymentMeta.badgeClass}`, ord.paymentMeta.label));
        const stTd = createEl("td");
        stTd.dataset.label = "Status";
        stTd.append(createEl("span", `badge ${ord.orderStatusMeta.badgeClass}`, ord.orderStatusMeta.label));
        const dtTd = createEl("td", "", formatDateTime(ord.createdAt));
        dtTd.dataset.label = "Date";
        tr.append(th, svcTd, itemsTd, totTd, payTd, stTd, dtTd);
        tbody.append(tr);
      });
      table.append(thead, tbody);
      wrap.append(table);
      ordersCard.append(wrap);

      const pager = createPaginationBar({
        totalItems: pageData.totalItems,
        currentPage: pageData.page,
        pageSize: pageData.pageSize,
        onPageChange: (nextPage) => {
          state.ordersPage = nextPage;
          render();
        },
      });
      if (pager) ordersCard.append(pager);
    }

    const billsCard = createEl("section", "card");
    billsCard.style.display = "grid";
    billsCard.style.gap = "var(--space-3)";
    const bh = createEl("div", "card-header");
    bh.style.marginBlockEnd = "0";
    bh.append(createEl("h2", "", "My Bills & Receipts"), createEl("span", "badge badge-neutral", "Firestore: bills"));
    billsCard.append(bh);

    if (state.billsLoading) {
      billsCard.append(createEl("p", "hint", "Loading your bills from Cloud Firestore..."));
    } else if (state.billsError) {
      billsCard.append(
        createEl("div", "sm-chart-empty", describeFirestoreError(state.billsError))
      );
    } else if (state.bills.length === 0) {
      billsCard.append(createEl("p", "hint", "No bills have been generated for your account yet."));
    } else {
      const list = createEl("div", "notification-list");
      sortNewest(state.bills).forEach((bill) => {
        const row = createEl("div", "notification-item");
        row.style.display = "flex";
        row.style.justifyContent = "space-between";
        row.style.alignItems = "center";
        row.style.flexWrap = "wrap";
        row.style.gap = "var(--space-2)";

        const left = createEl("div");
        left.append(
          createEl("strong", "", `${bill.billNumber} · ${bill.orderNumber}`),
          createEl("div", "hint", `${formatINR(bill.finalPayableAmount)} · ${bill.paymentStatus.toUpperCase()} · ${formatDateTime(bill.createdAt)}`)
        );
        const btn = createEl("button", "btn btn-secondary btn-sm", "View / Print");
        btn.type = "button";
        btn.addEventListener("click", () => openPrintableBillModal(bill));
        row.append(left, btn);
        list.append(row);
      });
      billsCard.append(list);
    }

    const payCard = createEl("section", "card");
    payCard.style.display = "grid";
    payCard.style.gap = "var(--space-3)";
    const ph = createEl("div", "card-header");
    ph.style.marginBlockEnd = "0";
    ph.append(createEl("h2", "", "My Payments"), createEl("span", "badge badge-neutral", "Firestore: payments"));
    payCard.append(ph);

    if (state.paymentsLoading) {
      payCard.append(createEl("p", "hint", "Loading your payment records from Cloud Firestore..."));
    } else if (state.paymentsError) {
      payCard.append(createEl("div", "sm-chart-empty", describeFirestoreError(state.paymentsError)));
    } else if (state.payments.length === 0) {
      payCard.append(createEl("p", "hint", "No payment records associated with your account yet."));
    } else {
      const list = createEl("div", "notification-list");
      sortNewest(state.payments).forEach((pay) => {
        const row = createEl("div", "notification-item");
        row.append(
          createEl("strong", "", `${pay.paymentId} · ${formatINR(pay.amount)} (${pay.method.toUpperCase()})`),
          createEl("span", "", `Status: ${pay.statusMeta.label} · Ref: ${pay.transactionRef} · ${formatDateTime(pay.createdAt)}`)
        );
        list.append(row);
      });
      payCard.append(list);
    }

    const profileCard = createEl("section", "card");
    profileCard.style.display = "grid";
    profileCard.style.gap = "var(--space-3)";
    const profHead = createEl("div", "card-header");
    profHead.style.marginBlockEnd = "0";
    profHead.append(
      createEl("h2", "", "My Customer Profile"),
      createEl("span", "badge badge-neutral", session.user.email || "Verified Account")
    );
    const profBanner = createEl("div", "form-banner");
    profBanner.setAttribute("role", "status");
    showBanner(profBanner, state.profileBanner.type, state.profileBanner.msg);

    const profForm = createEl("form");
    profForm.style.display = "grid";
    profForm.style.gap = "var(--space-3)";
    const profGrid = createEl("div", "form-grid-2");

    const nameField = createEl("div", "field-group");
    const nameLbl = createEl("label", "field-label", "Full Name");
    nameLbl.setAttribute("for", "cust-self-name");
    const nameIn = createEl("input", "input-control");
    nameIn.id = "cust-self-name";
    nameIn.type = "text";
    nameIn.required = true;
    nameIn.minLength = 2;
    nameIn.value = state.profileName;
    nameIn.addEventListener("input", () => {
      state.profileName = nameIn.value;
    });
    nameField.append(nameLbl, nameIn);

    const phoneField = createEl("div", "field-group");
    const phoneLbl = createEl("label", "field-label", "Mobile Number");
    phoneLbl.setAttribute("for", "cust-self-phone");
    const phoneIn = createEl("input", "input-control");
    phoneIn.id = "cust-self-phone";
    phoneIn.type = "tel";
    phoneIn.required = true;
    phoneIn.value = state.profilePhone;
    phoneIn.addEventListener("input", () => {
      state.profilePhone = phoneIn.value;
    });
    phoneField.append(phoneLbl, phoneIn);
    profGrid.append(nameField, phoneField);

    const saveProfBtn = createEl(
      "button",
      "btn btn-primary btn-sm",
      state.savingProfile ? "Saving Profile..." : "Save Profile Changes"
    );
    saveProfBtn.type = "submit";
    saveProfBtn.disabled = state.savingProfile;
    saveProfBtn.style.justifySelf = "start";

    profForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      state.savingProfile = true;
      state.profileBanner = { type: "", msg: "" };
      render();
      try {
        const updated = await updateOwnCustomerProfile({
          fullName: state.profileName,
          phone: state.profilePhone,
        });
        state.profileName = updated.fullName;
        state.profilePhone = updated.phone;
        state.profileBanner = { type: "success", msg: "Profile updated in Cloud Firestore." };
        const navName = document.getElementById("profile-name");
        if (navName) navName.textContent = updated.fullName;
        showToast({ title: "Profile Updated", message: updated.fullName, variant: "success" });
      } catch (err) {
        state.profileBanner = { type: "error", msg: err?.message || "Unable to save profile." };
      } finally {
        state.savingProfile = false;
        render();
      }
    });

    profForm.append(profGrid, saveProfBtn);
    profileCard.append(profHead, profBanner, profForm);

    dataMount.replaceChildren(trackerCard, ordersCard, billsCard, payCard, profileCard);
  };

  render();
  await attachRoleNotifications({
    inboxMountEl: notifMount,
    role: USER_ROLES.USER,
    uid,
    roleLabel: "Customer",
  });
  await subscribeToRoleOrders({
    role: USER_ROLES.USER,
    uid,
    onUpdate: (orders) => {
      state.ordersLoading = false;
      state.ordersError = null;
      state.orders = orders;
      render();
    },
    onError: (err) => {
      state.ordersLoading = false;
      state.ordersError = err;
      render();
    },
  });

  await subscribeToRoleBills({
    role: USER_ROLES.USER,
    uid,
    onUpdate: (bills) => {
      state.billsLoading = false;
      state.billsError = null;
      state.bills = bills;
      render();
    },
    onError: (err) => {
      state.billsLoading = false;
      state.billsError = err;
      render();
    },
  });

  await subscribeToRolePayments({
    role: USER_ROLES.USER,
    uid,
    onUpdate: (payments) => {
      state.paymentsLoading = false;
      state.paymentsError = null;
      state.payments = payments;
      render();
    },
    onError: (err) => {
      state.paymentsLoading = false;
      state.paymentsError = err;
      render();
    },
  });
}

function formatElapsedTimer(createdAt) {
  const start = toDateSafe(createdAt);
  if (!start) return { text: "0m", urgent: false, ms: 0 };
  const diffMins = Math.max(0, Math.floor((Date.now() - start.getTime()) / 60000));
  const text =
    diffMins < 1
      ? "<1m"
      : diffMins < 60
        ? `${diffMins}m`
        : `${Math.floor(diffMins / 60)}h ${diffMins % 60}m`;
  return { text, urgent: diffMins >= 15, ms: start.getTime() };
}

async function initChefWorkspace(mount, uid) {
  const state = { loading: true, error: null, orders: [], historyPage: 1 };
  const queueMount = createEl("div");
  queueMount.style.display = "grid";
  queueMount.style.gap = "var(--space-5)";
  const notifMount = createEl("div");
  mount.replaceChildren(queueMount, notifMount);

  const buildTicket = (ord) => {
    const ticket = createEl("article", "kds-ticket");
    const timer = formatElapsedTimer(ord.createdAt);

    const head = createEl("div", "kds-ticket-head");
    const leftHead = createEl("div");
    leftHead.append(
      createEl("strong", "", ord.orderNumber),
      createEl(
        "span",
        "hint",
        ` · ${ord.tableNumber ? `${ord.orderType} (${ord.tableNumber})` : ord.orderType}`
      )
    );
    const timerBadge = createEl("span", `kds-timer${timer.urgent ? " is-urgent" : ""}`, `Prep: ${timer.text}`);
    if (timer.ms) timerBadge.dataset.kdsStartMs = String(timer.ms);
    head.append(leftHead, timerBadge);

    const customerLine = createEl("div", "hint", `${ord.customerName} · ${formatDateTime(ord.createdAt)}`);

    const itemsUl = createEl("ul", "kds-items-list");
    if (ord.items.length > 0) {
      ord.items.forEach((it) => {
        itemsUl.append(createEl("li", "", `${it.quantity}× ${it.name}`));
      });
    } else {
      itemsUl.append(createEl("li", "", ord.itemsSummary));
    }

    ticket.append(head, customerLine, itemsUl);

    if (ord.notes) {
      const noteEl = createEl("div", "badge badge-warning", `Note: ${ord.notes}`);
      noteEl.style.justifySelf = "start";
      ticket.append(noteEl);
    }

    const actions = createEl("div", "sm-emp-actions");
    actions.append(createEl("span", `badge ${ord.orderStatusMeta.badgeClass}`, ord.orderStatusMeta.label));

    const attachActionBtn = (label, nextStatus, toastTitle, noteText, btnClass = "btn-primary") => {
      const btn = createEl("button", `btn ${btnClass} btn-sm`, label);
      btn.type = "button";
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await updateOrderStatusRecord(ord.id, nextStatus, { note: noteText });
          showToast({ title: toastTitle, message: ord.orderNumber, variant: "success" });
        } catch (err) {
          showToast({ title: "Update Failed", message: err?.message || "Permission denied.", variant: "error" });
        } finally {
          btn.disabled = false;
        }
      });
      actions.append(btn);
    };

    if (ord.orderStatus === "pending") {
      attachActionBtn("Accept Order", "accepted", "Order Accepted", "Chef accepted incoming ticket", "btn-secondary");
    } else if (ord.orderStatus === "accepted") {
      attachActionBtn("Start Preparing", "preparing", "Ticket Preparing", "Chef started preparation");
    } else if (ord.orderStatus === "preparing") {
      attachActionBtn("Mark Ready", "ready", "Order Ready", "Marked ready at kitchen pass");
    }

    ticket.append(actions);
    return ticket;
  };

  const render = () => {
    const incoming = sortNewest(
      state.orders.filter((o) => o.orderStatus === "pending" || o.orderStatus === "accepted")
    );
    const preparing = sortNewest(state.orders.filter((o) => o.orderStatus === "preparing"));
    const ready = sortNewest(state.orders.filter((o) => o.orderStatus === "ready"));
    const history = sortNewest(
      state.orders.filter((o) => o.orderStatus === "completed" || o.orderStatus === "cancelled")
    );

    const kpis = createEl("section", "kpi-grid");
    [
      ["Incoming Tickets", state.loading ? "..." : state.error ? "Unavailable" : String(incoming.length), "Pending acceptance or prep"],
      ["Preparing", state.loading ? "..." : state.error ? "Unavailable" : String(preparing.length), "Currently on station"],
      ["Ready for Pickup", state.loading ? "..." : state.error ? "Unavailable" : String(ready.length), "Awaiting cashier handover"],
      ["Order History", state.loading ? "..." : state.error ? "Unavailable" : String(history.length), "Completed / closed tickets"],
    ].forEach(([l, v, n]) => {
      const c = createEl("article", "kpi-card");
      c.append(createEl("span", "kpi-label", l), createEl("strong", "kpi-value", v), createEl("span", "kpi-delta", n));
      kpis.append(c);
    });

    const boardWrap = createEl("section");
    boardWrap.style.display = "grid";
    boardWrap.style.gap = "var(--space-3)";

    if (state.loading) {
      boardWrap.append(createEl("div", "card", "Loading live kitchen orders from Cloud Firestore..."));
    } else if (state.error) {
      boardWrap.append(createEl("div", "sm-chart-empty", describeFirestoreError(state.error)));
    } else {
      const board = createEl("div", "kds-board");
      [
        { title: "New & Accepted", badgeClass: "badge-warning", list: incoming, emptyText: "No incoming orders right now." },
        { title: "Preparing", badgeClass: "badge-gold", list: preparing, emptyText: "No orders currently cooking." },
        { title: "Ready for Pass", badgeClass: "badge-success", list: ready, emptyText: "No orders waiting on pass." },
      ].forEach((laneSpec) => {
        const lane = createEl("article", "kds-lane");
        const head = createEl("div", "kds-lane-head");
        head.append(
          createEl("h2", "", laneSpec.title),
          createEl("span", `badge ${laneSpec.badgeClass}`, String(laneSpec.list.length))
        );
        lane.append(head);

        if (laneSpec.list.length === 0) {
          lane.append(createEl("p", "hint", laneSpec.emptyText));
        } else {
          laneSpec.list.forEach((ord) => lane.append(buildTicket(ord)));
        }
        board.append(lane);
      });
      boardWrap.append(board);
    }

    // Chef Order History Table (Paginated)
    const historyCard = createEl("section", "card");
    historyCard.style.display = "grid";
    historyCard.style.gap = "var(--space-3)";
    const hh = createEl("div", "card-header");
    hh.style.marginBlockEnd = "0";
    hh.append(createEl("h2", "", "Kitchen Order History"), createEl("span", "badge badge-neutral", `${history.length} total`));
    historyCard.append(hh);

    if (history.length === 0) {
      historyCard.append(createEl("p", "hint", "Completed kitchen tickets appear here once orders finish."));
    } else {
      const pageData = paginateList(history, state.historyPage, 6);
      state.historyPage = pageData.page;
      const wrap = createEl("div", "table-wrapper");
      const tbl = createEl("table", "orbit-table");
      const thead = createEl("thead");
      const hr = createEl("tr");
      ["Order ID", "Service / Table", "Items", "Status", "Time"].forEach((c) => {
        const th = createEl("th", "", c);
        th.scope = "col";
        hr.append(th);
      });
      thead.append(hr);
      const tbody = createEl("tbody");
      pageData.slice.forEach((ord) => {
        const tr = createEl("tr");
        const th = createEl("th", "", ord.orderNumber);
        th.scope = "row";
        const svc = createEl("td", "", ord.tableNumber ? `${ord.orderType} (${ord.tableNumber})` : ord.orderType);
        svc.dataset.label = "Service / Table";
        const itemsTd = createEl("td", "", ord.itemsSummary);
        itemsTd.dataset.label = "Items";
        const stTd = createEl("td");
        stTd.dataset.label = "Status";
        stTd.append(createEl("span", `badge ${ord.orderStatusMeta.badgeClass}`, ord.orderStatusMeta.label));
        const dtTd = createEl("td", "", formatDateTime(ord.createdAt));
        dtTd.dataset.label = "Time";
        tr.append(th, svc, itemsTd, stTd, dtTd);
        tbody.append(tr);
      });
      tbl.append(thead, tbody);
      wrap.append(tbl);
      historyCard.append(wrap);

      const pager = createPaginationBar({
        totalItems: pageData.totalItems,
        currentPage: pageData.page,
        pageSize: pageData.pageSize,
        onPageChange: (nextPage) => {
          state.historyPage = nextPage;
          render();
        },
      });
      if (pager) historyCard.append(pager);
    }

    queueMount.replaceChildren(kpis, boardWrap, historyCard);
  };

  render();

  if (!mount._kdsTimerStarted) {
    mount._kdsTimerStarted = true;
    setInterval(() => {
      queueMount.querySelectorAll("[data-kds-start-ms]").forEach((badge) => {
        const ms = Number(badge.dataset.kdsStartMs);
        if (!ms) return;
        const timer = formatElapsedTimer(new Date(ms));
        badge.textContent = `Prep: ${timer.text}`;
        badge.className = `kds-timer${timer.urgent ? " is-urgent" : ""}`;
      });
    }, 30000);
  }

  await attachRoleNotifications({
    inboxMountEl: notifMount,
    role: USER_ROLES.CHEF,
    uid,
    roleLabel: "Chef",
  });
  await subscribeToRoleOrders({
    role: USER_ROLES.CHEF,
    uid,
    onUpdate: (orders) => {
      state.loading = false;
      state.error = null;
      state.orders = orders;
      render();
    },
    onError: (err) => {
      state.loading = false;
      state.error = err;
      render();
    },
  });
}

async function initCashierWorkspace(mount, session) {
  const uid = session.user.uid;
  const state = {
    ordersLoading: true,
    billsLoading: true,
    paymentsLoading: true,
    queuePage: 1,
    orders: [],
    bills: [],
    payments: [],
    ordersError: null,
    billsError: null,
    paymentsError: null,
  };

  const posMount = createEl("div");
  const ordersMount = createEl("div");
  const billingMount = createEl("div");
  const paymentsMount = createEl("div");
  const notifMount = createEl("div");
  mount.replaceChildren(posMount, ordersMount, billingMount, paymentsMount, notifMount);

  await initCashierPosTerminal(posMount);

  const renderOrders = () => {
    const queue = sortNewest(
      state.orders.filter((o) =>
        o.orderStatus === "pending" ||
        o.orderStatus === "ready" ||
        o.orderStatus === "completed"
      )
    );

    const card = createEl("section", "card");
    card.style.display = "grid";
    card.style.gap = "var(--space-3)";
    const h = createEl("div", "card-header");
    h.style.marginBlockEnd = "0";
    h.append(createEl("h2", "", "Counter Order Queue"), createEl("span", "badge badge-gold", "Cashier Fulfillment"));
    card.append(h);

    if (state.ordersLoading) {
      card.append(createEl("p", "hint", "Loading counter orders from Cloud Firestore..."));
    } else if (state.ordersError) {
      card.append(createEl("div", "sm-chart-empty", describeFirestoreError(state.ordersError)));
    } else if (queue.length === 0) {
      card.append(createEl("div", "sm-chart-empty", "No pending or ready orders in Firestore right now."));
    } else {
      const { pageItems, currentPage } = paginateList(queue, state.queuePage || 1, 6);
      state.queuePage = currentPage;
      const list = createEl("div", "notification-list");
      pageItems.forEach((ord) => {
        const row = createEl("div", "notification-item");
        row.style.display = "flex";
        row.style.flexWrap = "wrap";
        row.style.justifyContent = "space-between";
        row.style.alignItems = "center";
        row.style.gap = "var(--space-3)";

        const serviceLabel = ord.tableNumber
          ? `${ord.orderType} (${ord.tableNumber})`
          : ord.orderType || "Counter Pickup";

        const info = createEl("div");
        info.append(
          createEl("strong", "", `${ord.orderNumber} · ${ord.customerName} · ${formatINR(ord.totalAmount)}`),
          createEl("div", "hint", `${serviceLabel} · ${ord.itemsSummary} · Payment: ${ord.paymentMeta.label}`)
        );

        const actions = createEl("div", "sm-emp-actions");
        actions.append(createEl("span", `badge ${ord.orderStatusMeta.badgeClass}`, ord.orderStatusMeta.label));

        if (ord.orderStatus === "pending") {
          const btn = createEl("button", "btn btn-secondary btn-sm", "Accept Order");
          btn.type = "button";
          btn.addEventListener("click", async () => {
            btn.disabled = true;
            try {
              await updateOrderStatusRecord(ord.id, "accepted", { note: "Accepted at counter" });
              showToast({ title: "Order Accepted", message: ord.orderNumber, variant: "success" });
            } catch (err) {
              showToast({ title: "Action Failed", message: err?.message || "Permission denied.", variant: "error" });
            } finally {
              btn.disabled = false;
            }
          });
          actions.append(btn);
        } else if (ord.orderStatus === "ready") {
          const btn = createEl("button", "btn btn-primary btn-sm", "Mark Completed");
          btn.type = "button";
          btn.addEventListener("click", async () => {
            btn.disabled = true;
            try {
              await updateOrderStatusRecord(ord.id, "completed", { note: "Handed over by cashier" });
              showToast({ title: "Order Completed", message: ord.orderNumber, variant: "success" });
            } catch (err) {
              showToast({ title: "Action Failed", message: err?.message || "Permission denied.", variant: "error" });
            } finally {
              btn.disabled = false;
            }
          });
          actions.append(btn);
        }

        row.append(info, actions);
        list.append(row);
      });
      const pager = createPaginationBar({
        totalItems: queue.length,
        currentPage,
        pageSize: 6,
        onPageChange: (next) => {
          state.queuePage = next;
          renderOrders();
        },
      });
      card.append(list, pager);
    }

    ordersMount.replaceChildren(card);
  };

  const buildCashierSnapshot = () => ({
    collections: {
      orders: { ok: !state.ordersError, items: state.orders, error: state.ordersError ? { message: describeFirestoreError(state.ordersError) } : null },
      bills: { ok: !state.billsError, items: state.bills, error: state.billsError ? { message: describeFirestoreError(state.billsError) } : null },
      payments: { ok: !state.paymentsError, items: state.payments, error: state.paymentsError ? { message: describeFirestoreError(state.paymentsError) } : null },
    },
  });

  const renderBilling = () => {
    renderBillingManagementModule(billingMount, {
      loading: state.billsLoading || state.ordersLoading,
      allowGenerate: true,
      snapshot: buildCashierSnapshot(),
      onRefresh: async () => {
        renderBilling();
        renderPayments();
      },
    });
  };

  const renderPayments = () => {
    renderPaymentManagementModule(paymentsMount, {
      loading: state.paymentsLoading || state.billsLoading,
      session,
      snapshot: buildCashierSnapshot(),
      onRefresh: async () => {
        renderBilling();
        renderPayments();
      },
    });
  };

  renderOrders();
  renderBilling();
  renderPayments();
  await attachRoleNotifications({
    inboxMountEl: notifMount,
    role: USER_ROLES.CASHIER,
    uid,
    roleLabel: "Cashier",
  });

  await subscribeToRoleOrders({
    role: USER_ROLES.CASHIER,
    uid,
    onUpdate: (orders) => {
      state.ordersLoading = false;
      state.ordersError = null;
      state.orders = orders;
      renderOrders();
      renderBilling();
    },
    onError: (err) => {
      state.ordersLoading = false;
      state.ordersError = err;
      renderOrders();
      renderBilling();
    },
  });

  await subscribeToRoleBills({
    role: USER_ROLES.CASHIER,
    uid,
    onUpdate: (bills) => {
      state.billsLoading = false;
      state.billsError = null;
      state.bills = bills;
      renderBilling();
      renderPayments();
    },
    onError: (err) => {
      state.billsLoading = false;
      state.billsError = err;
      renderBilling();
      renderPayments();
    },
  });

  await subscribeToRolePayments({
    role: USER_ROLES.CASHIER,
    uid,
    onUpdate: (payments) => {
      state.paymentsLoading = false;
      state.paymentsError = null;
      state.payments = payments;
      renderBilling();
      renderPayments();
    },
    onError: (err) => {
      state.paymentsLoading = false;
      state.paymentsError = err;
      renderBilling();
      renderPayments();
    },
  });
}
