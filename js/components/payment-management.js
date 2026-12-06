import {
  PAYMENT_METHODS,
  PAYMENT_STATUS_VALUES,
  PAYMENT_LEDGER_STATUS_META,
  computePaymentDashboardMetrics,
  filterPayments,
} from "../utils/payment-validation.js";
import { normalizeBillRecord } from "../utils/billing-validation.js";
import { USER_ROLES } from "../utils/constants.js";
import { formatINR, toDateSafe } from "../utils/super-master-analytics.js";
import {
  recordAuthorizedPayment,
  recordCashRefund,
} from "../services/payment-service.js";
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

function ensurePaymentDetailsDialog() {
  let dialog = document.getElementById("orbit-payment-details-dialog");
  if (dialog) return dialog;

  dialog = document.createElement("dialog");
  dialog.id = "orbit-payment-details-dialog";
  dialog.className = "orbit-dialog orbit-dialog-lg";
  dialog.setAttribute("aria-labelledby", "orbit-pay-details-title");

  const header = createEl("div", "dialog-header");
  const title = createEl("h2", "", "Payment & Refund Details");
  title.id = "orbit-pay-details-title";
  const closeBtn = createEl("button", "dialog-close", "×");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "Close Payment Details dialog");
  closeBtn.addEventListener("click", () => dialog.close());
  header.append(title, closeBtn);

  const body = createEl("div");
  body.id = "orbit-pay-details-body";
  body.style.display = "grid";
  body.style.gap = "var(--space-4)";

  dialog.append(header, body);
  document.body.append(dialog);
  return dialog;
}

export function openPaymentDetailsDialog(payment, { canManageRefunds = false, onRefresh } = {}) {
  const dialog = ensurePaymentDetailsDialog();
  const body = document.getElementById("orbit-pay-details-body");
  if (!body || !payment) return;

  const metaGrid = createEl("div", "sm-emp-profile-grid");
  metaGrid.style.marginBlock = "0";
  [
    ["Payment ID", payment.paymentId],
    ["Related Order ID", payment.orderNumber || payment.orderId || "—"],
    ["Related Bill ID", payment.billNumber || payment.billId || "—"],
    ["Customer", payment.customerLabel],
    ["Amount", formatINR(payment.amount)],
    ["Refunded Amount", formatINR(payment.refundedAmount)],
    ["Payment Method", payment.methodLabel],
    ["Payment Status", payment.statusMeta.label],
    ["Transaction Reference", payment.transactionRef],
    ["Recorded By", `${payment.recordedBy} (${payment.recordedByRole})`],
    ["Payment Date & Time", formatDateTime(payment.createdAt)],
  ].forEach(([l, v]) => {
    const cell = createEl("div", "sm-module-fact");
    cell.append(createEl("span", "", l), createEl("strong", "", v));
    metaGrid.append(cell);
  });

  // Refund History Section
  const historyWrap = createEl("div");
  historyWrap.style.display = "grid";
  historyWrap.style.gap = "var(--space-2)";
  historyWrap.append(createEl("h4", "", `Refund History (${payment.refundHistory.length})`));
  if (payment.refundHistory.length === 0) {
    historyWrap.append(createEl("p", "hint", "No refunds recorded against this payment."));
  } else {
    const list = createEl("div", "notification-list");
    payment.refundHistory.forEach((entry) => {
      const row = createEl("div", "notification-item");
      row.append(
        createEl("strong", "", `Refunded ${formatINR(entry.amount)} · Ref: ${entry.reference || "—"}`),
        createEl("span", "", `${entry.reason || "Cash refund"} · By ${entry.recordedBy || "Staff"} · ${formatDateTime(entry.timestamp)}`)
      );
      list.append(row);
    });
    historyWrap.append(list);
  }

  const sections = [metaGrid, historyWrap];

  // Cash Refund Form (only for authorized Cashier/Super Master on Cash + Successful + remaining > 0)
  const remaining = Math.max(0, Number((payment.amount - payment.refundedAmount).toFixed(2)));
  if (canManageRefunds) {
    const refundCard = createEl("div", "card");
    refundCard.style.padding = "var(--space-4)";
    refundCard.style.display = "grid";
    refundCard.style.gap = "var(--space-3)";
    refundCard.append(createEl("h4", "", "Refund Action"));

    if (payment.method !== "cash") {
      refundCard.append(
        createEl(
          "p",
          "hint",
          "Automated refunds for UPI, Card, or Online payments require an approved payment provider API integration."
        )
      );
    } else if (payment.status !== "successful" || remaining <= 0) {
      refundCard.append(
        createEl(
          "p",
          "hint",
          "This payment has no refundable cash balance remaining."
        )
      );
    } else {
      const banner = createEl("div", "form-banner");
      banner.hidden = true;
      banner.setAttribute("role", "status");

      const form = createEl("form");
      form.style.display = "grid";
      form.style.gap = "var(--space-3)";

      const amtGroup = createEl("div", "field-group");
      const amtLabel = createEl("label", "field-label", `Cash Refund Amount (Max ${formatINR(remaining)})`);
      amtLabel.setAttribute("for", "orbit-refund-amount");
      const amtInput = createEl("input", "input-control");
      amtInput.id = "orbit-refund-amount";
      amtInput.type = "number";
      amtInput.min = "1";
      amtInput.max = String(remaining);
      amtInput.step = "0.01";
      amtInput.required = true;
      amtInput.value = String(remaining);
      amtGroup.append(amtLabel, amtInput);

      const refGroup = createEl("div", "field-group");
      const refLabel = createEl("label", "field-label", "Refund Voucher / Reference");
      refLabel.setAttribute("for", "orbit-refund-ref");
      const refInput = createEl("input", "input-control");
      refInput.id = "orbit-refund-ref";
      refInput.type = "text";
      refInput.required = true;
      refInput.placeholder = "REF-CASH-001";
      refGroup.append(refLabel, refInput);

      const reasonGroup = createEl("div", "field-group");
      const reasonLabel = createEl("label", "field-label", "Refund Reason");
      reasonLabel.setAttribute("for", "orbit-refund-reason");
      const reasonInput = createEl("input", "input-control");
      reasonInput.id = "orbit-refund-reason";
      reasonInput.type = "text";
      reasonInput.required = true;
      reasonInput.placeholder = "Customer returned item at counter";
      reasonGroup.append(reasonLabel, reasonInput);

      const submitBtn = createEl("button", "btn btn-primary btn-sm", "Confirm Cash Refund");
      submitBtn.type = "submit";

      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (submitBtn.disabled) return;
        submitBtn.disabled = true;
        showBanner(banner, "", "");
        try {
          await recordCashRefund(payment.paymentId, {
            amount: amtInput.value,
            reference: refInput.value,
            reason: reasonInput.value,
          });
          dialog.close();
          showToast({
            title: "Cash Refund Recorded",
            message: `${formatINR(amtInput.value)} refunded on ${payment.paymentId}.`,
            variant: "success",
          });
          await onRefresh?.(false);
        } catch (err) {
          showBanner(banner, "error", err?.message || "Unable to record cash refund.");
        } finally {
          submitBtn.disabled = false;
        }
      });

      form.append(amtGroup, refGroup, reasonGroup, submitBtn);
      refundCard.append(banner, form);
    }
    sections.push(refundCard);
  }

  const actions = createEl("div", "dialog-actions");
  const closeBtn = createEl("button", "btn btn-ghost btn-sm", "Close");
  closeBtn.type = "button";
  closeBtn.addEventListener("click", () => dialog.close());
  actions.append(closeBtn);
  sections.push(actions);

  body.replaceChildren(...sections);
  dialog.showModal();
}

/**
 * Renders the Step 14 Payment Management System for Super Master (`#sm-view-payments`)
 * and Cashier (`cashier.html`).
 */
export function renderPaymentManagementModule(
  container,
  { snapshot, loading, session, onRefresh }
) {
  if (!container) return;

  const isAuthorizedStaff = Boolean(
    session?.isVerified &&
      session.hasVerifiedClaim &&
      (session.role === USER_ROLES.SUPER_MASTER || session.role === USER_ROLES.CASHIER)
  );

  const state = container._smPayState || {
    search: "",
    method: "all",
    status: "all",
    date: "",
    payments: [],
    bills: [],
    onRefresh,
  };
  const payCol = snapshot?.collections?.payments;
  const billCol = snapshot?.collections?.bills;

  state.payments = payCol?.ok ? payCol.items : [];
  state.bills = billCol?.ok ? billCol.items.map(normalizeBillRecord) : [];
  state.onRefresh = onRefresh;
  container._smPayState = state;

  const metrics = computePaymentDashboardMetrics(state.payments);
  const unpaidBills = state.bills.filter((b) => b.paymentStatus !== "paid" && b.paymentStatus !== "refunded");

  // 1. KPI Summary Card
  const headerCard = createEl("article", "card");
  headerCard.style.display = "grid";
  headerCard.style.gap = "var(--space-4)";

  const header = createEl("div", "card-header");
  header.style.marginBlockEnd = "0";
  const headerInfo = createEl("div");
  headerInfo.append(
    createEl("h2", "", "Payment Management"),
    createEl("p", "hint", "Monitor verified Firestore payments, counter cash settlements, transaction references, and cash refund logs.")
  );
  const actions = createEl("div", "sm-emp-actions");
  const refreshBtn = createEl("button", "btn btn-secondary btn-sm", "Refresh");
  refreshBtn.type = "button";
  refreshBtn.addEventListener("click", () => state.onRefresh?.(true));
  actions.append(refreshBtn);
  header.append(headerInfo, actions);

  const kpiGrid = createEl("div", "sm-kpi-grid");
  [
    ["Total Payments", loading ? "..." : payCol?.ok ? String(metrics.totalPayments) : "Unavailable", "Firestore: payments"],
    ["Successful Payments", loading ? "..." : payCol?.ok ? String(metrics.successfulPayments) : "Unavailable", "Verified completed receipts"],
    ["Pending Payments", loading ? "..." : payCol?.ok ? String(metrics.pendingPayments) : "Unavailable", "Awaiting confirmation"],
    ["Failed Payments", loading ? "..." : payCol?.ok ? String(metrics.failedPayments) : "Unavailable", "Rejected / failed entries"],
    ["Total Amount Received", loading ? "..." : payCol?.ok ? formatINR(metrics.totalAmountReceived) : "Unavailable", "Net of recorded refunds"],
  ].forEach(([l, v, n]) => {
    const c = createEl("article", "kpi-card sm-kpi-card");
    c.append(
      createEl("span", "kpi-label", l),
      loading ? createEl("span", "sm-skeleton-block") : createEl("strong", "kpi-value", v),
      createEl("span", "kpi-delta", n)
    );
    kpiGrid.append(c);
  });

  const gatewayNotice = createEl("div", "form-banner");
  gatewayNotice.dataset.state = "warning";
  gatewayNotice.textContent =
    "Payment Provider Notice: Authorized Cashier and Super Master accounts can record counter Cash payments directly. UPI, Card, and Online gateway processing requires an approved payment provider & trusted backend webhook and cannot be marked Successful solely from browser input.";

  headerCard.append(header, kpiGrid, gatewayNotice);

  // 2. Record Cash Payment Card (if authorized staff)
  let recordCard = null;
  if (isAuthorizedStaff) {
    recordCard = createEl("article", "card");
    recordCard.style.display = "grid";
    recordCard.style.gap = "var(--space-3)";
    const rh = createEl("div", "card-header");
    rh.style.marginBlockEnd = "0";
    rh.append(
      createEl("h3", "", "Record Authorized Cash Payment"),
      createEl("span", "badge badge-gold", "Duplicate-Safe")
    );
    const rBanner = createEl("div", "form-banner");
    rBanner.hidden = true;
    rBanner.setAttribute("role", "status");

    const formRow = createEl("div", "sm-menu-toolbar");
    const billSelect = createEl("select", "select-control");
    billSelect.id = "sm-pay-bill-select";
    billSelect.setAttribute("aria-label", "Select unpaid bill");
    if (unpaidBills.length === 0) {
      const opt = createEl("option", "", "No unpaid bills pending settlement");
      opt.value = "";
      billSelect.append(opt);
      billSelect.disabled = true;
    } else {
      unpaidBills.forEach((b) => {
        const opt = createEl(
          "option",
          "",
          `${b.billNumber} · ${b.customerName} (${formatINR(b.finalPayableAmount)})`
        );
        opt.value = b.billId;
        billSelect.append(opt);
      });
    }

    const methodSelect = createEl("select", "select-control");
    methodSelect.id = "sm-pay-method-select";
    methodSelect.setAttribute("aria-label", "Payment method");
    PAYMENT_METHODS.forEach((m) => {
      const opt = createEl("option", "", m.label);
      opt.value = m.key;
      opt.disabled = !m.browserRecordable;
      methodSelect.append(opt);
    });

    const refInput = createEl("input", "input-control");
    refInput.type = "text";
    refInput.id = "sm-pay-ref-input";
    refInput.placeholder = "Receipt ref (optional)";

    const payBtn = createEl("button", "btn btn-primary btn-sm", "Record Cash Payment");
    payBtn.type = "button";
    payBtn.disabled = unpaidBills.length === 0 || loading;

    payBtn.addEventListener("click", async () => {
      if (!billSelect.value || payBtn.disabled) return;
      payBtn.disabled = true;
      showBanner(rBanner, "", "");
      try {
        const payId = await recordAuthorizedPayment({
          billId: billSelect.value,
          method: methodSelect.value,
          transactionRef: refInput.value,
        });
        showBanner(rBanner, "success", `Payment ${payId} recorded and synced with Bill & Order.`);
        showToast({ title: "Payment Recorded", message: payId, variant: "success" });
        await state.onRefresh?.(false);
      } catch (err) {
        showBanner(rBanner, "error", err?.message || "Unable to record payment.");
      } finally {
        payBtn.disabled = unpaidBills.length === 0;
      }
    });

    formRow.append(billSelect, methodSelect, refInput, payBtn);
    recordCard.append(rh, rBanner, formRow);
  }

  // 3. Payment Records Table
  const listCard = createEl("article", "card");
  listCard.style.display = "grid";
  listCard.style.gap = "var(--space-4)";
  const lh = createEl("div", "card-header");
  lh.style.marginBlockEnd = "0";
  lh.append(
    createEl("h3", "", "Payment Records"),
    createEl("span", "badge badge-neutral", "Firestore: payments")
  );

  const toolbar = createEl("div", "sm-menu-toolbar");
  const searchInput = createEl("input", "input-control");
  searchInput.type = "search";
  searchInput.id = "sm-pay-search";
  searchInput.placeholder = "Search Payment ID, Order ID, or Bill ID...";
  searchInput.setAttribute("aria-label", "Search payment records");
  searchInput.value = state.search;

  const methodFilter = createEl("select", "select-control");
  methodFilter.id = "sm-pay-method-filter";
  methodFilter.setAttribute("aria-label", "Filter by payment method");
  [["all", "All Methods"], ...PAYMENT_METHODS.map((m) => [m.key, m.key.toUpperCase()])].forEach(
    ([v, l]) => {
      const opt = createEl("option", "", l);
      opt.value = v;
      methodFilter.append(opt);
    }
  );
  methodFilter.value = state.method;

  const statusFilter = createEl("select", "select-control");
  statusFilter.id = "sm-pay-status-filter";
  statusFilter.setAttribute("aria-label", "Filter by payment status");
  [
    ["all", "All Statuses"],
    ...PAYMENT_STATUS_VALUES.map((s) => [s, PAYMENT_LEDGER_STATUS_META[s].label]),
  ].forEach(([v, l]) => {
    const opt = createEl("option", "", l);
    opt.value = v;
    statusFilter.append(opt);
  });
  statusFilter.value = state.status;

  const dateFilter = createEl("input", "input-control");
  dateFilter.type = "date";
  dateFilter.id = "sm-pay-date-filter";
  dateFilter.setAttribute("aria-label", "Filter payments by date");
  dateFilter.value = state.date;

  toolbar.append(searchInput, methodFilter, statusFilter, dateFilter);
  const tableMount = createEl("div");

  const renderPayTable = () => {
    if (loading) {
      tableMount.replaceChildren(createEl("p", "hint", "Loading payment records from Cloud Firestore..."));
      return;
    }
    if (!payCol?.ok) {
      tableMount.replaceChildren(
        createEl("div", "sm-chart-empty", payCol?.error?.message || "Unable to load payments.")
      );
      return;
    }

    const filtered = filterPayments(state.payments, {
      search: state.search,
      method: state.method,
      status: state.status,
      date: state.date,
      includeCustomerDetails: isAuthorizedStaff,
    });

    if (filtered.length === 0) {
      const emptyBox = createEl("div", "sm-chart-empty");
      emptyBox.append(
        createEl("strong", "", state.payments.length === 0 ? "No Payment Records in Firestore Yet" : "No Matching Payments"),
        createEl(
          "span",
          "",
          state.payments.length === 0
            ? "Cash payments recorded against generated bills appear here automatically."
            : "Adjust your search or method/status/date filters."
        )
      );
      tableMount.replaceChildren(emptyBox);
      return;
    }

    const wrapper = createEl("div", "table-wrapper");
    wrapper.tabIndex = 0;
    wrapper.setAttribute("role", "region");
    wrapper.setAttribute("aria-label", "Payment Records Table");

    const table = createEl("table", "orbit-table");
    table.append(createEl("caption", "", `Payments (${filtered.length} of ${state.payments.length})`));

    const thead = createEl("thead");
    const hr = createEl("tr");
    ["Payment ID", "Order ID", "Bill ID", "Customer", "Amount", "Method", "Status", "Transaction Ref", "Date & Time", "Actions"].forEach((col) => {
      const th = createEl("th", "", col);
      th.scope = "col";
      hr.append(th);
    });
    thead.append(hr);

    const tbody = createEl("tbody");
    filtered.forEach((pay) => {
      const tr = createEl("tr");
      const idTh = createEl("th", "", pay.paymentId);
      idTh.scope = "row";

      const ordTd = createEl("td", "", pay.orderNumber);
      ordTd.dataset.label = "Order ID";
      const billTd = createEl("td", "", pay.billNumber);
      billTd.dataset.label = "Bill ID";
      const custTd = createEl("td", "", pay.customerLabel);
      custTd.dataset.label = "Customer";
      const amtTd = createEl("td", "", pay.refundedAmount > 0 ? `${formatINR(pay.amount)} (−${formatINR(pay.refundedAmount)})` : formatINR(pay.amount));
      amtTd.dataset.label = "Amount";
      const methodTd = createEl("td", "", pay.method.toUpperCase());
      methodTd.dataset.label = "Method";

      const stTd = createEl("td");
      stTd.dataset.label = "Status";
      stTd.append(createEl("span", `badge ${pay.statusMeta.badgeClass}`, pay.statusMeta.label));

      const refTd = createEl("td", "", pay.transactionRef);
      refTd.dataset.label = "Transaction Ref";
      const dtTd = createEl("td", "", formatDateTime(pay.createdAt));
      dtTd.dataset.label = "Date & Time";

      const actTd = createEl("td");
      actTd.dataset.label = "Actions";
      const viewBtn = createEl("button", "btn btn-secondary btn-sm", "View Details");
      viewBtn.type = "button";
      viewBtn.addEventListener("click", () =>
        openPaymentDetailsDialog(pay, {
          canManageRefunds: isAuthorizedStaff,
          onRefresh: state.onRefresh,
        })
      );
      actTd.append(viewBtn);

      tr.append(idTh, ordTd, billTd, custTd, amtTd, methodTd, stTd, refTd, dtTd, actTd);
      tbody.append(tr);
    });

    table.append(thead, tbody);
    wrapper.append(table);
    tableMount.replaceChildren(wrapper);
  };

  searchInput.addEventListener("input", () => {
    state.search = searchInput.value;
    renderPayTable();
  });
  methodFilter.addEventListener("change", () => {
    state.method = methodFilter.value;
    renderPayTable();
  });
  statusFilter.addEventListener("change", () => {
    state.status = statusFilter.value;
    renderPayTable();
  });
  dateFilter.addEventListener("change", () => {
    state.date = dateFilter.value;
    renderPayTable();
  });

  renderPayTable();
  listCard.append(lh, toolbar, tableMount);

  const blocks = [headerCard];
  if (recordCard) blocks.push(recordCard);
  blocks.push(listCard);
  container.replaceChildren(...blocks);
}
