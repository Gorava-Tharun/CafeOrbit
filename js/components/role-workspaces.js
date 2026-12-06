import { subscribeToRoleOrders, updateOrderStatusRecord } from "../services/order-service.js";
import { subscribeToRoleBills } from "../services/billing-service.js";
import { subscribeToRolePayments } from "../services/payment-service.js";
import { subscribeToRoleNotifications } from "../services/notification-service.js";
import { describeFirestoreError } from "../services/super-master-service.js";
import { USER_ROLES } from "../utils/constants.js";
import { formatINR, toDateSafe } from "../utils/super-master-analytics.js";
import { renderBillingManagementModule, openPrintableBillModal } from "./billing-management.js";
import { renderPaymentManagementModule } from "./payment-management.js";
import { renderRoleNotificationCenter } from "./notification-management.js";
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
    hour: "2-digit",
    minute: "2-digit",
  });
}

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
    await initCustomerWorkspace(mount, uid);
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

async function initCustomerWorkspace(mount, uid) {
  const state = {
    ordersLoading: true,
    billsLoading: true,
    paymentsLoading: true,
    orders: [],
    bills: [],
    payments: [],
    ordersError: null,
    billsError: null,
    paymentsError: null,
  };

  const notifMount = createEl("div");
  const dataMount = createEl("div");
  dataMount.style.display = "grid";
  dataMount.style.gap = "var(--space-5)";
  mount.replaceChildren(dataMount, notifMount);

  const render = () => {
    const ordersCard = createEl("section", "card");
    ordersCard.style.display = "grid";
    ordersCard.style.gap = "var(--space-3)";
    const oh = createEl("div", "card-header");
    oh.style.marginBlockEnd = "0";
    oh.append(
      createEl("h2", "", "My Orders"),
      createEl("a", "btn btn-primary btn-sm", "Order from Menu")
    );
    oh.lastChild.href = "index.html#menu";
    ordersCard.append(oh);

    if (state.ordersLoading) {
      ordersCard.append(createEl("p", "hint", "Loading your orders from Cloud Firestore..."));
    } else if (state.ordersError) {
      ordersCard.append(
        createEl("div", "sm-chart-empty", describeFirestoreError(state.ordersError))
      );
    } else if (state.orders.length === 0) {
      const empty = createEl("div", "sm-chart-empty");
      empty.append(
        createEl("strong", "", "No Orders Yet"),
        createEl("span", "", "Items you place from the CafeOrbit menu will appear here with live status updates.")
      );
      ordersCard.append(empty);
    } else {
      const wrap = createEl("div", "table-wrapper");
      const table = createEl("table", "orbit-table");
      const thead = createEl("thead");
      const hr = createEl("tr");
      ["Order ID", "Items", "Total", "Payment", "Status", "Date"].forEach((c) => {
        const th = createEl("th", "", c);
        th.scope = "col";
        hr.append(th);
      });
      thead.append(hr);

      const tbody = createEl("tbody");
      sortNewest(state.orders).forEach((ord) => {
        const tr = createEl("tr");
        const th = createEl("th", "", ord.orderNumber);
        th.scope = "row";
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
        tr.append(th, itemsTd, totTd, payTd, stTd, dtTd);
        tbody.append(tr);
      });
      table.append(thead, tbody);
      wrap.append(table);
      ordersCard.append(wrap);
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

    dataMount.replaceChildren(ordersCard, billsCard, payCard);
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

async function initChefWorkspace(mount, uid) {
  const state = { loading: true, error: null, orders: [] };
  const queueMount = createEl("div");
  queueMount.style.display = "grid";
  queueMount.style.gap = "var(--space-5)";
  const notifMount = createEl("div");
  mount.replaceChildren(queueMount, notifMount);

  const render = () => {
    const queue = sortNewest(
      state.orders.filter((o) =>
        o.orderStatus === "accepted" ||
        o.orderStatus === "preparing" ||
        o.orderStatus === "ready"
      )
    );
    const acceptedCount = queue.filter((o) => o.orderStatus === "accepted").length;
    const preparingCount = queue.filter((o) => o.orderStatus === "preparing").length;
    const readyCount = queue.filter((o) => o.orderStatus === "ready").length;

    const kpis = createEl("section", "kpi-grid");
    [
      ["Accepted Tickets", state.loading ? "..." : state.error ? "Unavailable" : String(acceptedCount), "Ready to start cooking"],
      ["Preparing", state.loading ? "..." : state.error ? "Unavailable" : String(preparingCount), "Currently on station"],
      ["Ready for Pickup", state.loading ? "..." : state.error ? "Unavailable" : String(readyCount), "Awaiting cashier handover"],
    ].forEach(([l, v, n]) => {
      const c = createEl("article", "kpi-card");
      c.append(createEl("span", "kpi-label", l), createEl("strong", "kpi-value", v), createEl("span", "kpi-delta", n));
      kpis.append(c);
    });

    const queueCard = createEl("section", "card");
    queueCard.style.display = "grid";
    queueCard.style.gap = "var(--space-3)";
    const h = createEl("div", "card-header");
    h.style.marginBlockEnd = "0";
    h.append(createEl("h2", "", "Kitchen Order Queue"), createEl("span", "badge badge-gold", "Live Firestore KOT"));
    queueCard.append(h);

    if (state.loading) {
      queueCard.append(createEl("p", "hint", "Loading accepted kitchen orders from Cloud Firestore..."));
    } else if (state.error) {
      queueCard.append(createEl("div", "sm-chart-empty", describeFirestoreError(state.error)));
    } else if (queue.length === 0) {
      queueCard.append(createEl("div", "sm-chart-empty", "No accepted or active kitchen orders in Firestore right now."));
    } else {
      const list = createEl("div", "notification-list");
      queue.forEach((ord) => {
        const row = createEl("div", "notification-item");
        row.style.display = "flex";
        row.style.flexWrap = "wrap";
        row.style.justifyContent = "space-between";
        row.style.alignItems = "center";
        row.style.gap = "var(--space-3)";

        const info = createEl("div");
        info.append(
          createEl("strong", "", `${ord.orderNumber} · ${ord.customerName} (${ord.orderType})`),
          createEl("div", "hint", `${ord.itemsSummary} · ${formatDateTime(ord.createdAt)}`)
        );

        const actions = createEl("div", "sm-emp-actions");
        actions.append(createEl("span", `badge ${ord.orderStatusMeta.badgeClass}`, ord.orderStatusMeta.label));

        if (ord.orderStatus === "accepted") {
          const btn = createEl("button", "btn btn-primary btn-sm", "Start Preparing");
          btn.type = "button";
          btn.addEventListener("click", async () => {
            btn.disabled = true;
            try {
              await updateOrderStatusRecord(ord.id, "preparing", { note: "Chef started preparation" });
              showToast({ title: "Ticket Preparing", message: ord.orderNumber, variant: "success" });
            } catch (err) {
              showToast({ title: "Update Failed", message: err?.message || "Permission denied.", variant: "error" });
            } finally {
              btn.disabled = false;
            }
          });
          actions.append(btn);
        } else if (ord.orderStatus === "preparing") {
          const btn = createEl("button", "btn btn-primary btn-sm", "Mark Ready");
          btn.type = "button";
          btn.addEventListener("click", async () => {
            btn.disabled = true;
            try {
              await updateOrderStatusRecord(ord.id, "ready", { note: "Marked ready at kitchen pass" });
              showToast({ title: "Order Ready", message: ord.orderNumber, variant: "success" });
            } catch (err) {
              showToast({ title: "Update Failed", message: err?.message || "Permission denied.", variant: "error" });
            } finally {
              btn.disabled = false;
            }
          });
          actions.append(btn);
        }

        row.append(info, actions);
        list.append(row);
      });
      queueCard.append(list);
    }

    queueMount.replaceChildren(kpis, queueCard);
  };

  render();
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
    orders: [],
    bills: [],
    payments: [],
    ordersError: null,
    billsError: null,
    paymentsError: null,
  };

  const ordersMount = createEl("div");
  const billingMount = createEl("div");
  const paymentsMount = createEl("div");
  const notifMount = createEl("div");
  mount.replaceChildren(ordersMount, billingMount, paymentsMount, notifMount);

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
      const list = createEl("div", "notification-list");
      queue.slice(0, 12).forEach((ord) => {
        const row = createEl("div", "notification-item");
        row.style.display = "flex";
        row.style.flexWrap = "wrap";
        row.style.justifyContent = "space-between";
        row.style.alignItems = "center";
        row.style.gap = "var(--space-3)";

        const info = createEl("div");
        info.append(
          createEl("strong", "", `${ord.orderNumber} · ${ord.customerName} · ${formatINR(ord.totalAmount)}`),
          createEl("div", "hint", `${ord.itemsSummary} · Payment: ${ord.paymentMeta.label}`)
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
      card.append(list);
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
