import {
  ALLOWED_ORDER_TRANSITIONS,
  PAYMENT_STATUS_META,
  computeOrderDashboardMetrics,
  filterAndSortOrdersDetailed,
} from "../utils/order-validation.js";
import {
  ORDER_STATUS_BUCKETS,
  formatINR,
  toDateSafe,
} from "../utils/super-master-analytics.js";
import { USER_ROLES } from "../utils/constants.js";
import {
  updateOrderPaymentStatusRecord,
  updateOrderStatusRecord,
} from "../services/order-service.js";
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
 * Renders the Step 12 Order Management System inside `#sm-view-orders`:
 * - 6 real-Firestore KPI cards (Total, Pending, Preparing, Ready, Completed, Cancelled)
 * - Search, status filter, payment filter, and sorting toolbar
 * - Complete Order List table (with authorized-only customer phone exposure)
 * - Order Details & Status Management modal
 */
export function renderOrderManagementModule(
  container,
  { snapshot, loading, session, onRefresh }
) {
  if (!container) return;

  const isAuthorizedSuperMaster = Boolean(
    session?.isVerified &&
      session.hasVerifiedClaim &&
      session.role === USER_ROLES.SUPER_MASTER
  );

  const state = container._smOrdersState || {
    search: "",
    status: "all",
    paymentStatus: "all",
    date: "",
    sort: "newest",
    orders: [],
    includeCustomerPhone: isAuthorizedSuperMaster,
    onRefresh,
  };
  const ordersCol = snapshot?.collections?.orders;
  const paymentsCol = snapshot?.collections?.payments;
  state.orders = ordersCol?.ok ? ordersCol.items : [];
  state.payments = paymentsCol?.ok ? paymentsCol.items : [];
  state.includeCustomerPhone = isAuthorizedSuperMaster;
  state.onRefresh = onRefresh;
  container._smOrdersState = state;

  bindOrderDialogsOnce(state);

  const metrics = computeOrderDashboardMetrics(state.orders);

  // 1. Header & 6 Real-Firestore KPI Cards
  const headerCard = createEl("article", "card");
  headerCard.style.display = "grid";
  headerCard.style.gap = "var(--space-4)";

  const header = createEl("div", "card-header");
  header.style.marginBlockEnd = "0";
  const headerInfo = createEl("div");
  headerInfo.append(
    createEl("h2", "", "Order Management"),
    createEl("p", "hint", "Monitor live customer orders, payment states, line items, and fulfillment progress from Cloud Firestore (`orders`).")
  );
  const actions = createEl("div", "sm-emp-actions");
  const refreshBtn = createEl("button", "btn btn-secondary btn-sm", "Refresh");
  refreshBtn.type = "button";
  refreshBtn.addEventListener("click", () => state.onRefresh?.(true));
  actions.append(refreshBtn);
  header.append(headerInfo, actions);

  const kpiGrid = createEl("div", "sm-kpi-grid");
  const kpiSpecs = [
    ["Total Orders", loading ? "..." : ordersCol?.ok ? String(metrics.totalOrders) : "Unavailable", "All Firestore orders"],
    ["Pending Orders", loading ? "..." : ordersCol?.ok ? String(metrics.pendingOrders) : "Unavailable", "Awaiting kitchen acceptance"],
    ["Preparing Orders", loading ? "..." : ordersCol?.ok ? String(metrics.preparingOrders) : "Unavailable", "In active kitchen prep"],
    ["Ready Orders", loading ? "..." : ordersCol?.ok ? String(metrics.readyOrders) : "Unavailable", "Ready for pickup or table"],
    ["Completed Orders", loading ? "..." : ordersCol?.ok ? String(metrics.completedOrders) : "Unavailable", "Delivered & settled"],
    ["Cancelled Orders", loading ? "..." : ordersCol?.ok ? String(metrics.cancelledOrders) : "Unavailable", "Cancelled / voided orders"],
  ];

  kpiSpecs.forEach(([label, val, note]) => {
    const kpi = createEl("article", "kpi-card sm-kpi-card");
    kpi.append(
      createEl("span", "kpi-label", label),
      loading ? createEl("span", "sm-skeleton-block") : createEl("strong", "kpi-value", val),
      createEl("span", "kpi-delta", note)
    );
    kpiGrid.append(kpi);
  });

  headerCard.append(header, kpiGrid);

  // 2. Order List Card
  const listCard = createEl("article", "card");
  listCard.style.display = "grid";
  listCard.style.gap = "var(--space-4)";

  const listHeader = createEl("div", "card-header");
  listHeader.style.marginBlockEnd = "0";
  listHeader.append(
    createEl("h3", "", "Order List"),
    createEl("span", "badge badge-neutral", "Firestore: orders")
  );

  const toolbar = createEl("div", "sm-menu-toolbar");
  toolbar.style.gridTemplateColumns = "minmax(0, 1.3fr) repeat(4, minmax(120px, 0.7fr))";
  const searchInput = createEl("input", "input-control");
  searchInput.type = "search";
  searchInput.id = "sm-orders-search";
  searchInput.placeholder = "Search Order ID or customer name...";
  searchInput.setAttribute("aria-label", "Search orders by ID or customer name");
  searchInput.value = state.search;

  const statusSelect = createEl("select", "select-control");
  statusSelect.id = "sm-orders-status-filter";
  statusSelect.setAttribute("aria-label", "Filter orders by order status");
  [
    ["all", "All Order Statuses"],
    ...ORDER_STATUS_BUCKETS.map((b) => [b.key, b.label]),
  ].forEach(([v, l]) => {
    const opt = createEl("option", "", l);
    opt.value = v;
    statusSelect.append(opt);
  });
  statusSelect.value = state.status;

  const paymentSelect = createEl("select", "select-control");
  paymentSelect.id = "sm-orders-payment-filter";
  paymentSelect.setAttribute("aria-label", "Filter orders by payment status");
  [
    ["all", "All Payment Statuses"],
    ...Object.values(PAYMENT_STATUS_META).map((m) => [m.key, m.label]),
  ].forEach(([v, l]) => {
    const opt = createEl("option", "", l);
    opt.value = v;
    paymentSelect.append(opt);
  });
  paymentSelect.value = state.paymentStatus;

  const dateInput = createEl("input", "input-control");
  dateInput.type = "date";
  dateInput.id = "sm-orders-date-filter";
  dateInput.setAttribute("aria-label", "Filter orders by date");
  dateInput.value = state.date;

  const sortSelect = createEl("select", "select-control");
  sortSelect.id = "sm-orders-sort";
  sortSelect.setAttribute("aria-label", "Sort orders");
  [
    ["newest", "Newest First"],
    ["oldest", "Oldest First"],
    ["amount-desc", "Highest Amount"],
    ["amount-asc", "Lowest Amount"],
  ].forEach(([v, l]) => {
    const opt = createEl("option", "", l);
    opt.value = v;
    sortSelect.append(opt);
  });
  sortSelect.value = state.sort;

  toolbar.append(searchInput, statusSelect, paymentSelect, dateInput, sortSelect);

  const tableMount = createEl("div");
  const renderTable = () => {
    if (loading) {
      tableMount.replaceChildren(createEl("p", "hint", "Loading live orders from Cloud Firestore..."));
      return;
    }

    if (!ordersCol?.ok) {
      tableMount.replaceChildren(
        createEl("div", "sm-chart-empty", ordersCol?.error?.message || "Unable to load orders.")
      );
      return;
    }

    const filtered = filterAndSortOrdersDetailed(state.orders, state);
    if (filtered.length === 0) {
      const emptyBox = createEl("div", "sm-chart-empty");
      emptyBox.append(
        createEl("strong", "", state.orders.length === 0 ? "No Orders in Firestore Yet" : "No Matching Orders"),
        createEl(
          "span",
          "",
          state.orders.length === 0
            ? "Live customer orders stored in Cloud Firestore (`orders`) will appear here automatically."
            : "Adjust your Order ID / customer search or status filters."
        )
      );
      tableMount.replaceChildren(emptyBox);
      return;
    }

    const wrapper = createEl("div", "table-wrapper");
    wrapper.tabIndex = 0;
    wrapper.setAttribute("role", "region");
    wrapper.setAttribute("aria-label", "Orders List Table");

    const table = createEl("table", "orbit-table");
    table.append(createEl("caption", "", `Orders (${filtered.length} of ${state.orders.length})`));

    const thead = createEl("thead");
    const headRow = createEl("tr");
    [
      "Order ID",
      "Customer Name",
      "Customer Phone",
      "Ordered Items",
      "Item Quantities",
      "Total Amount",
      "Payment Status",
      "Order Status",
      "Order Date & Time",
      "Actions",
    ].forEach((col) => {
      const th = createEl("th", "", col);
      th.scope = "col";
      headRow.append(th);
    });
    thead.append(headRow);

    const tbody = createEl("tbody");
    filtered.forEach((order) => {
      const tr = createEl("tr");
      const idTh = createEl("th", "", order.orderNumber);
      idTh.scope = "row";

      const nameTd = createEl("td", "", order.customerName);
      nameTd.dataset.label = "Customer Name";

      const phoneTd = createEl("td", "", order.customerPhone);
      phoneTd.dataset.label = "Customer Phone";

      const itemsTd = createEl("td", "", order.itemsSummary);
      itemsTd.dataset.label = "Ordered Items";

      const qtyTd = createEl("td", "", `${order.totalQuantity} unit${order.totalQuantity === 1 ? "" : "s"}`);
      qtyTd.dataset.label = "Item Quantities";

      const amtTd = createEl("td", "", formatINR(order.totalAmount));
      amtTd.dataset.label = "Total Amount";

      const payTd = createEl("td");
      payTd.dataset.label = "Payment Status";
      payTd.append(
        createEl("span", `badge ${order.paymentMeta.badgeClass}`, order.paymentMeta.label)
      );

      const statusTd = createEl("td");
      statusTd.dataset.label = "Order Status";
      statusTd.append(
        createEl("span", `badge ${order.orderStatusMeta.badgeClass}`, order.orderStatusMeta.label)
      );

      const dateTd = createEl("td", "", formatDateTime(order.createdAt));
      dateTd.dataset.label = "Order Date & Time";

      const actionsTd = createEl("td");
      actionsTd.dataset.label = "Actions";
      const manageBtn = createEl("button", "btn btn-secondary btn-sm", "View / Manage");
      manageBtn.type = "button";
      manageBtn.addEventListener("click", () => openOrderDetailsDialog(order, state));
      actionsTd.append(manageBtn);

      tr.append(
        idTh,
        nameTd,
        phoneTd,
        itemsTd,
        qtyTd,
        amtTd,
        payTd,
        statusTd,
        dateTd,
        actionsTd
      );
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
  paymentSelect.addEventListener("change", () => {
    state.paymentStatus = paymentSelect.value;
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
  listCard.append(listHeader, toolbar, tableMount);
  container.replaceChildren(headerCard, listCard);
}

function openOrderDetailsDialog(order, state) {
  const dialog = document.getElementById("sm-order-details-dialog");
  const titleEl = document.getElementById("sm-order-details-title");
  const banner = document.getElementById("sm-order-details-banner");
  const metaMount = document.getElementById("sm-order-meta-grid");
  const itemsMount = document.getElementById("sm-order-items-mount");
  const timelineMount = document.getElementById("sm-order-timeline-mount");
  const statusSelect = document.getElementById("order-manage-status");
  const paySelect = document.getElementById("order-manage-payment");
  const noteInput = document.getElementById("order-manage-note");
  const idInput = document.getElementById("order-manage-id");
  const statusSaveBtn = document.getElementById("sm-order-status-save-btn");
  if (!dialog || !metaMount || !itemsMount) return;

  showBanner(banner, "", "");
  if (titleEl) titleEl.textContent = `Order ${order.orderNumber}`;
  if (idInput) idInput.value = order.id;

  const allowedNext = ALLOWED_ORDER_TRANSITIONS[order.orderStatus] || [];
  if (statusSelect) {
    const validChoices = [order.orderStatus, ...allowedNext];
    statusSelect.replaceChildren(
      ...ORDER_STATUS_BUCKETS.filter((b) => validChoices.includes(b.key)).map((b) => {
        const opt = createEl(
          "option",
          "",
          b.key === order.orderStatus ? `${b.label} (Current)` : b.label
        );
        opt.value = b.key;
        return opt;
      })
    );
    statusSelect.value = order.orderStatus;
    statusSelect.disabled = allowedNext.length === 0;
  }
  if (statusSaveBtn) statusSaveBtn.disabled = allowedNext.length === 0;

  if (paySelect) paySelect.value = order.paymentStatus;
  if (noteInput) noteInput.value = "";

  const linkedPay = (state.payments || []).find(
    (p) => p?.orderId === order.id || p?.orderNumber === order.orderNumber
  );

  metaMount.replaceChildren(
    ...[
      ["Customer Name", order.customerName],
      ["Customer Phone", order.customerPhone],
      ["Customer Email", order.customerEmail || "—"],
      ["Order Type", order.orderType],
      ["Subtotal", formatINR(order.subtotal)],
      ["Tax / Charges", formatINR(order.taxAmount)],
      ["Discount", order.discountAmount > 0 ? `−${formatINR(order.discountAmount)}` : formatINR(0)],
      ["Final Total", formatINR(order.totalAmount)],
      ["Payment Record", linkedPay ? `${linkedPay.paymentId || linkedPay.id} (${linkedPay.transactionRef || linkedPay.method || "cash"})` : order.paymentMeta.label],
      ["Order Date & Time", formatDateTime(order.createdAt)],
    ].map(([label, value]) => {
      const box = createEl("div", "sm-module-fact");
      box.append(createEl("span", "", label), createEl("strong", "", value));
      return box;
    })
  );

  if (timelineMount) {
    timelineMount.replaceChildren(
      createEl("h4", "", "Order Timeline"),
      ...order.timeline.map((entry) => {
        const row = createEl("div", "notification-item");
        row.append(
          createEl("strong", "", `${String(entry.status || "").toUpperCase()} · ${entry.actor || "System"} (${entry.actorRole || "system"})`),
          createEl("span", "", `${entry.note || "Status updated"} · ${formatDateTime(entry.timestamp)}`)
        );
        return row;
      })
    );
  }

  if (order.items.length === 0) {
    itemsMount.replaceChildren(createEl("p", "hint", "No line items attached to this order document."));
  } else {
    const wrap = createEl("div", "table-wrapper");
    const tbl = createEl("table", "orbit-table");
    const thead = createEl("thead");
    const hr = createEl("tr");
    ["Item", "Qty", "Unit Price", "Line Total"].forEach((c) => {
      const th = createEl("th", "", c);
      th.scope = "col";
      hr.append(th);
    });
    thead.append(hr);

    const tbody = createEl("tbody");
    order.items.forEach((line) => {
      const r = createEl("tr");
      const th = createEl("th", "", line.name);
      th.scope = "row";
      const q = createEl("td", "", String(line.quantity));
      q.dataset.label = "Qty";
      const p = createEl("td", "", formatINR(line.unitPrice));
      p.dataset.label = "Unit Price";
      const t = createEl("td", "", formatINR(line.lineTotal));
      t.dataset.label = "Line Total";
      r.append(th, q, p, t);
      tbody.append(r);
    });
    tbl.append(thead, tbody);
    wrap.append(tbl);
    itemsMount.replaceChildren(wrap);
  }

  dialog._activeOrder = order;
  dialog._sharedState = state;
  dialog.showModal();
}

function bindOrderDialogsOnce(sharedState) {
  const dialog = document.getElementById("sm-order-details-dialog");
  if (!dialog || dialog.dataset.bound === "true") return;
  dialog.dataset.bound = "true";

  document.querySelectorAll("[data-close-order-dialog]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById(btn.dataset.closeOrderDialog)?.close();
    });
  });

  const banner = document.getElementById("sm-order-details-banner");
  const statusBtn = document.getElementById("sm-order-status-save-btn");
  const payBtn = document.getElementById("sm-order-payment-save-btn");
  const statusSelect = document.getElementById("order-manage-status");
  const paySelect = document.getElementById("order-manage-payment");
  const noteInput = document.getElementById("order-manage-note");

  const applyStatusUpdate = async (orderId, nextStatus, note) => {
    if (statusBtn) statusBtn.disabled = true;
    try {
      await updateOrderStatusRecord(orderId, nextStatus, { note });
      dialog.close();
      showToast({
        title: "Order Status Updated",
        message: `Order updated to ${nextStatus}.`,
        variant: "success",
      });
      await sharedState.onRefresh?.(false);
    } catch (err) {
      showBanner(banner, "error", err?.message || "Unable to update order status.");
    } finally {
      if (statusBtn) statusBtn.disabled = false;
    }
  };

  statusBtn?.addEventListener("click", async () => {
    const order = dialog._activeOrder;
    if (!order || statusBtn.disabled) return;
    const nextStatus = statusSelect?.value;
    const note = noteInput?.value || "";

    if (nextStatus === "cancelled" && order.orderStatus !== "cancelled") {
      const confirmDlg = document.getElementById("sm-order-confirm-dialog");
      const msgEl = document.getElementById("sm-order-confirm-message");
      const confirmBtn = document.getElementById("sm-order-confirm-btn");
      if (confirmDlg && confirmBtn) {
        if (msgEl) {
          msgEl.textContent = `Cancel order ${order.orderNumber} for ${order.customerName}? This marks the order as Cancelled in Firestore.`;
        }
        const freshBtn = confirmBtn.cloneNode(true);
        confirmBtn.replaceWith(freshBtn);
        freshBtn.addEventListener("click", async () => {
          freshBtn.disabled = true;
          try {
            confirmDlg.close();
            await applyStatusUpdate(order.id, nextStatus, note);
          } finally {
            freshBtn.disabled = false;
          }
        });
        confirmDlg.showModal();
        return;
      }
    }

    await applyStatusUpdate(order.id, nextStatus, note);
  });

  payBtn?.addEventListener("click", async () => {
    const order = dialog._activeOrder;
    if (!order || payBtn.disabled) return;
    const nextPay = paySelect?.value;
    payBtn.disabled = true;
    try {
      await updateOrderPaymentStatusRecord(order.id, nextPay);
      dialog.close();
      showToast({
        title: "Payment Status Updated",
        message: `Order payment marked as ${nextPay}.`,
        variant: "success",
      });
      await sharedState.onRefresh?.(false);
    } catch (err) {
      showBanner(banner, "error", err?.message || "Unable to update payment status.");
    } finally {
      payBtn.disabled = false;
    }
  });
}
