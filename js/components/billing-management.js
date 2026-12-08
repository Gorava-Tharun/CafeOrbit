import {
  computeBillingDashboardMetrics,
  filterBills,
  findEligibleOrdersForBilling,
} from "../utils/billing-validation.js";
import { formatINR } from "../utils/super-master-analytics.js";
import {
  createEl,
  createPaginationBar,
  formatDateTime,
  paginateList,
  showBanner,
} from "../utils/dom-helpers.js";
import {
  generateBillFromOrder,
  recordCashPaymentForBill,
} from "../services/billing-service.js";
import { isSafeImageUrl } from "../utils/menu-validation.js";
import { showToast } from "./toast.js";

function formatBillMoney(amount, symbol = "₹") {
  if (!symbol || symbol === "₹") return formatINR(amount);
  const num = Number(amount) || 0;
  return `${symbol}${num.toFixed(2)}`;
}

/**
 * Ensures the shared printable receipt <dialog> exists in the DOM
 * (shared across Super Master, Cashier, and Customer views).
 */
function ensureReceiptDialog() {
  let dialog = document.getElementById("orbit-bill-receipt-dialog");
  if (dialog) return dialog;

  dialog = document.createElement("dialog");
  dialog.id = "orbit-bill-receipt-dialog";
  dialog.className = "orbit-dialog orbit-dialog-lg orbit-receipt-dialog";
  dialog.setAttribute("aria-labelledby", "orbit-receipt-title");

  const header = createEl("div", "dialog-header orbit-no-print");
  const title = createEl("h2", "", "Bill Receipt");
  title.id = "orbit-receipt-title";
  const closeX = createEl("button", "dialog-close", "×");
  closeX.type = "button";
  closeX.setAttribute("aria-label", "Close receipt");
  closeX.addEventListener("click", () => dialog.close());
  header.append(title, closeX);

  const sheet = createEl("div", "orbit-receipt-sheet is-80mm");
  sheet.id = "orbit-receipt-sheet";

  const toolsBar = createEl("div", "sm-emp-actions orbit-no-print");
  toolsBar.id = "orbit-receipt-tools";
  toolsBar.style.justifyContent = "space-between";
  toolsBar.style.marginBlockEnd = "var(--space-2)";

  const widthGroup = createEl("div", "sm-emp-actions");
  const btn80 = createEl("button", "btn btn-secondary btn-sm", "80mm");
  btn80.type = "button";
  const btn58 = createEl("button", "btn btn-ghost btn-sm", "58mm");
  btn58.type = "button";
  const applyWidth = (mode) => {
    sheet.classList.toggle("is-58mm", mode === "58mm");
    sheet.classList.toggle("is-80mm", mode === "80mm");
    btn80.className = `btn ${mode === "80mm" ? "btn-secondary" : "btn-ghost"} btn-sm`;
    btn58.className = `btn ${mode === "58mm" ? "btn-secondary" : "btn-ghost"} btn-sm`;
  };
  btn80.addEventListener("click", () => applyWidth("80mm"));
  btn58.addEventListener("click", () => applyWidth("58mm"));
  widthGroup.append(btn80, btn58);

  const splitSelect = createEl("select", "select-control");
  splitSelect.id = "orbit-receipt-split-select";
  splitSelect.setAttribute("aria-label", "Split bill across guests");
  splitSelect.style.maxInlineSize = "170px";
  [
    ["1", "Full Bill (1 Guest)"],
    ["2", "Split ÷ 2 Guests"],
    ["3", "Split ÷ 3 Guests"],
    ["4", "Split ÷ 4 Guests"],
  ].forEach(([v, l]) => {
    const opt = createEl("option", "", l);
    opt.value = v;
    splitSelect.append(opt);
  });
  splitSelect.addEventListener("change", () => {
    const splitRow = document.getElementById("orbit-receipt-split-row");
    const splitVal = document.getElementById("orbit-receipt-split-val");
    const splitLabel = document.getElementById("orbit-receipt-split-label");
    if (!splitRow || !splitVal || !splitLabel) return;
    const guests = Math.max(1, Number(splitSelect.value) || 1);
    const total = Number(sheet.dataset.finalTotal || 0);
    const sym = sheet.dataset.currencySymbol || "₹";
    if (guests <= 1) {
      splitRow.hidden = true;
    } else {
      splitLabel.textContent = `Split Per Guest (÷ ${guests})`;
      splitVal.textContent = formatBillMoney(total / guests, sym);
      splitRow.hidden = false;
    }
  });
  toolsBar.append(widthGroup, splitSelect);

  const actions = createEl("div", "dialog-actions orbit-no-print");
  const closeBtn = createEl("button", "btn btn-ghost btn-sm", "Close");
  closeBtn.type = "button";
  closeBtn.addEventListener("click", () => dialog.close());
  const printBtn = createEl("button", "btn btn-primary btn-sm", "Print Receipt");
  printBtn.type = "button";
  printBtn.addEventListener("click", () => window.print());
  actions.append(closeBtn, printBtn);

  dialog.append(header, toolsBar, sheet, actions);
  document.body.append(dialog);
  return dialog;
}

export function openPrintableBillModal(bill) {
  const dialog = ensureReceiptDialog();
  const sheet = document.getElementById("orbit-receipt-sheet");
  if (!sheet || !bill) return;
  sheet.dataset.finalTotal = String(bill.finalPayableAmount || 0);
  sheet.dataset.currencySymbol = bill.currencySymbol || "₹";
  const splitSelect = document.getElementById("orbit-receipt-split-select");
  if (splitSelect) splitSelect.value = "1";

  const sym = bill.currencySymbol || "₹";
  const brandBlock = createEl("div", "orbit-receipt-head");
  if (bill.cafeLogoUrl && isSafeImageUrl(bill.cafeLogoUrl)) {
    const logoImg = document.createElement("img");
    logoImg.src = bill.cafeLogoUrl;
    logoImg.alt = `${bill.cafeName} logo`;
    logoImg.width = 48;
    logoImg.height = 48;
    logoImg.style.borderRadius = "var(--radius-md)";
    logoImg.style.objectFit = "cover";
    logoImg.style.marginInline = "auto";
    logoImg.style.marginBlockEnd = "var(--space-1)";
    brandBlock.append(logoImg);
  }
  brandBlock.append(
    createEl("strong", "orbit-receipt-brand", bill.cafeName),
    createEl("div", "orbit-receipt-sub", bill.cafeAddress)
  );
  if (bill.cafePhone || bill.cafeEmail || bill.cafeGst || bill.cafeWebsite) {
    brandBlock.append(
      createEl(
        "div",
        "orbit-receipt-sub",
        [
          bill.cafePhone ? `Tel: ${bill.cafePhone}` : "",
          bill.cafeEmail ? bill.cafeEmail : "",
          bill.cafeGst ? `GSTIN: ${bill.cafeGst}` : "",
          bill.cafeWebsite ? bill.cafeWebsite : "",
        ]
          .filter(Boolean)
          .join(" · ")
      )
    );
  }

  const metaBlock = createEl("div", "orbit-receipt-meta");
  [
    ["Bill No", bill.billNumber],
    ["Order No", bill.orderNumber],
    ["Date", formatDateTime(bill.createdAt)],
    ["Customer", bill.customerName],
    ["Payment", `${bill.paymentMethod.toUpperCase()} (${bill.paymentStatus.toUpperCase()})`],
  ].forEach(([k, v]) => {
    const row = createEl("div", "orbit-receipt-row");
    row.append(createEl("span", "", k), createEl("strong", "", v));
    metaBlock.append(row);
  });

  const table = createEl("table", "orbit-receipt-table");
  const thead = createEl("thead");
  const hr = createEl("tr");
  ["Item", "Qty", "Rate", "Amount"].forEach((col) => {
    const th = createEl("th", "", col);
    th.scope = "col";
    hr.append(th);
  });
  thead.append(hr);

  const tbody = createEl("tbody");
  bill.items.forEach((item) => {
    const tr = createEl("tr");
    tr.append(
      createEl("td", "", item.name || "Item"),
      createEl("td", "", String(item.quantity ?? 1)),
      createEl("td", "", formatBillMoney(item.unitPrice ?? 0, sym)),
      createEl("td", "", formatBillMoney(item.lineTotal ?? 0, sym))
    );
    tbody.append(tr);
  });
  table.append(thead, tbody);

  const totalsBlock = createEl("div", "orbit-receipt-totals");
  [
    ["Subtotal", formatBillMoney(bill.subtotal, sym)],
    ["Discount", bill.discountAmount > 0 ? `−${formatBillMoney(bill.discountAmount, sym)}` : formatBillMoney(0, sym)],
    [`${bill.taxName || "Tax"} (${bill.taxRate}%)`, formatBillMoney(bill.taxAmount, sym)],
    ["Grand Total", formatBillMoney(bill.finalPayableAmount, sym)],
  ].forEach(([k, v], idx) => {
    const row = createEl("div", idx === 3 ? "orbit-receipt-row orbit-receipt-grand" : "orbit-receipt-row");
    row.append(createEl("span", "", k), createEl("strong", "", v));
    totalsBlock.append(row);
  });

  const splitRow = createEl("div", "orbit-receipt-row");
  splitRow.id = "orbit-receipt-split-row";
  splitRow.hidden = true;
  const splitLabel = createEl("span", "", "Split Per Guest");
  splitLabel.id = "orbit-receipt-split-label";
  const splitVal = createEl("strong", "", formatBillMoney(bill.finalPayableAmount, sym));
  splitVal.id = "orbit-receipt-split-val";
  splitRow.append(splitLabel, splitVal);
  totalsBlock.append(splitRow);

  const thanks = createEl(
    "p",
    "orbit-receipt-thanks",
    bill.billFooterMessage || "Thank you for dining with CafeOrbit! Fresh craft, every cup."
  );

  sheet.replaceChildren(brandBlock, metaBlock, table, totalsBlock, thanks);
  dialog.showModal();
}

/**
 * Renders the Step 13 Billing Management System cleanly for either
 * Super Master (`#sm-view-billing`) or Cashier (`cashier.html`).
 */
export function renderBillingManagementModule(
  container,
  { snapshot, loading, onRefresh, allowGenerate = true }
) {
  if (!container) return;

  const state = container._smBillingState || {
    search: "",
    paymentStatus: "all",
    date: "",
    page: 1,
    bills: [],
    orders: [],
    payments: [],
    onRefresh,
  };

  const billsCol = snapshot?.collections?.bills;
  const ordersCol = snapshot?.collections?.orders;
  const paymentsCol = snapshot?.collections?.payments;

  state.bills = billsCol?.ok ? billsCol.items : [];
  state.orders = ordersCol?.ok ? ordersCol.items : [];
  state.payments = paymentsCol?.ok ? paymentsCol.items : [];
  state.onRefresh = onRefresh;
  container._smBillingState = state;

  const metrics = computeBillingDashboardMetrics(state.bills);
  const eligibleOrders = findEligibleOrdersForBilling(state.orders, state.bills);

  // 1. KPI Summary Card
  const headerCard = createEl("article", "card");
  headerCard.style.display = "grid";
  headerCard.style.gap = "var(--space-4)";

  const header = createEl("div", "card-header");
  header.style.marginBlockEnd = "0";
  const headerInfo = createEl("div");
  headerInfo.append(
    createEl("h2", "", "Billing & Receipt Management"),
    createEl("p", "hint", "Generate duplicate-safe bills from verified orders, record counter cash settlements, and print receipts.")
  );
  const actions = createEl("div", "sm-emp-actions");
  const refreshBtn = createEl("button", "btn btn-secondary btn-sm", "Refresh");
  refreshBtn.type = "button";
  refreshBtn.addEventListener("click", () => state.onRefresh?.(true));
  actions.append(refreshBtn);
  header.append(headerInfo, actions);

  const kpiGrid = createEl("div", "sm-kpi-grid");
  [
    ["Total Bills", loading ? "..." : billsCol?.ok ? String(metrics.totalBills) : "Unavailable", "Firestore: bills"],
    ["Today's Bills", loading ? "..." : billsCol?.ok ? String(metrics.todayBills) : "Unavailable", "Generated today"],
    ["Paid Bills", loading ? "..." : billsCol?.ok ? String(metrics.paidBills) : "Unavailable", "Settled invoices"],
    ["Unpaid Bills", loading ? "..." : billsCol?.ok ? String(metrics.unpaidBills) : "Unavailable", "Awaiting settlement"],
    ["Total Billed Amount", loading ? "..." : billsCol?.ok ? formatINR(metrics.totalBilledAmount) : "Unavailable", "Recalculated from bills"],
  ].forEach(([label, val, note]) => {
    const kpi = createEl("article", "kpi-card sm-kpi-card");
    kpi.append(
      createEl("span", "kpi-label", label),
      loading ? createEl("span", "sm-skeleton-block") : createEl("strong", "kpi-value", val),
      createEl("span", "kpi-delta", note)
    );
    kpiGrid.append(kpi);
  });

  headerCard.append(header, kpiGrid);

  // 2. Generate Bill from Order Card
  let genCard = null;
  if (allowGenerate) {
    genCard = createEl("article", "card");
    genCard.style.display = "grid";
    genCard.style.gap = "var(--space-3)";
    const genHeader = createEl("div", "card-header");
    genHeader.style.marginBlockEnd = "0";
    genHeader.append(
      createEl("h3", "", "Generate Bill from Existing Order"),
      createEl("span", "badge badge-gold", "Duplicate-Safe")
    );
    const genBanner = createEl("div", "form-banner");
    genBanner.hidden = true;
    genBanner.setAttribute("role", "status");
    genBanner.setAttribute("aria-live", "polite");

    const genForm = createEl("div", "sm-emp-toolbar");
    const orderSelect = createEl("select", "select-control");
    orderSelect.id = "sm-bill-order-select";
    orderSelect.setAttribute("aria-label", "Select unbilled order");
    if (eligibleOrders.length === 0) {
      const noneOpt = createEl("option", "", "No unbilled active orders available");
      noneOpt.value = "";
      orderSelect.append(noneOpt);
      orderSelect.disabled = true;
    } else {
      eligibleOrders.forEach((o) => {
        const opt = createEl(
          "option",
          "",
          `${o.orderNumber} · ${o.customerName} (${formatINR(o.totalAmount)})`
        );
        opt.value = o.id;
        orderSelect.append(opt);
      });
    }

    const methodSelect = createEl("select", "select-control");
    methodSelect.id = "sm-bill-payment-method";
    methodSelect.setAttribute("aria-label", "Initial billing settlement");
    [
      ["unpaid", "Generate Unpaid Bill (Settle Later)"],
      ["cash", "Cash Counter Payment (Mark Paid)"],
    ].forEach(([v, l]) => {
      const opt = createEl("option", "", l);
      opt.value = v;
      methodSelect.append(opt);
    });

    const genBtn = createEl("button", "btn btn-primary btn-sm", "Generate Bill");
    genBtn.type = "button";
    genBtn.id = "sm-generate-bill-btn";
    genBtn.disabled = eligibleOrders.length === 0 || loading;

    genBtn.addEventListener("click", async () => {
      const selectedOrderId = orderSelect.value;
      if (!selectedOrderId || genBtn.disabled) return;
      const method = methodSelect.value;
      genBtn.disabled = true;
      showBanner(genBanner, "", "");
      try {
        const bill = await generateBillFromOrder(selectedOrderId, {
          paymentMethod: method,
          markCashPaid: method === "cash",
        });
        showBanner(
          genBanner,
          "success",
          `Generated ${bill.billNumber} for ${bill.orderNumber} (${formatINR(bill.finalPayableAmount)}).`
        );
        showToast({
          title: "Bill Generated",
          message: `${bill.billNumber} saved to Cloud Firestore.`,
          variant: "success",
        });
        await state.onRefresh?.(false);
      } catch (err) {
        showBanner(genBanner, "error", err?.message || "Unable to generate bill.");
      } finally {
        genBtn.disabled = eligibleOrders.length === 0;
      }
    });

    genForm.append(orderSelect, methodSelect, genBtn);
    const note = createEl(
      "p",
      "hint",
      "Totals are recalculated strictly from stored Firestore order line items and Cafe Settings. Online payment verification requires a trusted backend webhook (not simulated in browser)."
    );
    genCard.append(genHeader, genBanner, genForm, note);
  }

  // 3. Bills List Card
  const listCard = createEl("article", "card");
  listCard.style.display = "grid";
  listCard.style.gap = "var(--space-4)";
  const listHeader = createEl("div", "card-header");
  listHeader.style.marginBlockEnd = "0";
  listHeader.append(
    createEl("h3", "", "Bills & Invoices"),
    createEl("span", "badge badge-neutral", "Firestore: bills")
  );

  const toolbar = createEl("div", "sm-emp-toolbar");
  const searchInput = createEl("input", "input-control");
  searchInput.type = "search";
  searchInput.id = "sm-bill-search";
  searchInput.placeholder = "Search Bill ID, Order ID, or customer...";
  searchInput.setAttribute("aria-label", "Search bills");
  searchInput.value = state.search;

  const statusSelect = createEl("select", "select-control");
  statusSelect.id = "sm-bill-status-filter";
  statusSelect.setAttribute("aria-label", "Filter bills by payment status");
  [
    ["all", "All Payment Statuses"],
    ["paid", "Paid Bills"],
    ["unpaid", "Unpaid Bills"],
  ].forEach(([v, l]) => {
    const opt = createEl("option", "", l);
    opt.value = v;
    statusSelect.append(opt);
  });
  statusSelect.value = state.paymentStatus;

  const dateInput = createEl("input", "input-control");
  dateInput.type = "date";
  dateInput.id = "sm-bill-date-filter";
  dateInput.setAttribute("aria-label", "Filter bills by date");
  dateInput.value = state.date;

  toolbar.append(searchInput, statusSelect, dateInput);
  const tableMount = createEl("div");

  const renderBillsTable = () => {
    if (loading) {
      tableMount.replaceChildren(createEl("p", "hint", "Loading bills from Cloud Firestore..."));
      return;
    }
    if (!billsCol?.ok) {
      tableMount.replaceChildren(
        createEl("div", "sm-chart-empty", billsCol?.error?.message || "Unable to load bills.")
      );
      return;
    }

    const filtered = filterBills(state.bills, state);
    if (filtered.length === 0) {
      const emptyBox = createEl("div", "sm-chart-empty");
      emptyBox.append(
        createEl("strong", "", state.bills.length === 0 ? "No Bills Generated Yet" : "No Matching Bills"),
        createEl(
          "span",
          "",
          state.bills.length === 0
            ? "Generate a bill from an existing order above to create an invoice record in Cloud Firestore."
            : "Adjust your Bill ID / Order ID search, date, or payment filter."
        )
      );
      tableMount.replaceChildren(emptyBox);
      return;
    }

    const wrapper = createEl("div", "table-wrapper");
    wrapper.tabIndex = 0;
    wrapper.setAttribute("role", "region");
    wrapper.setAttribute("aria-label", "Bills Table");

    const table = createEl("table", "orbit-table");
    table.append(createEl("caption", "", `Bills (${filtered.length} of ${state.bills.length})`));

    const thead = createEl("thead");
    const hr = createEl("tr");
    ["Bill ID", "Order ID", "Customer", "Subtotal", "Tax", "Final Amount", "Payment Status", "Date & Time", "Actions"].forEach((col) => {
      const th = createEl("th", "", col);
      th.scope = "col";
      hr.append(th);
    });
    thead.append(hr);

    const { pageItems, currentPage } = paginateList(filtered, state.page || 1, 8);
    state.page = currentPage;

    const tbody = createEl("tbody");
    pageItems.forEach((bill) => {
      const tr = createEl("tr");
      const idTh = createEl("th", "", bill.billNumber);
      idTh.scope = "row";

      const ordTd = createEl("td", "", bill.orderNumber);
      ordTd.dataset.label = "Order ID";
      const custTd = createEl("td", "", bill.customerName);
      custTd.dataset.label = "Customer";
      const subTd = createEl("td", "", formatBillMoney(bill.subtotal, bill.currencySymbol));
      subTd.dataset.label = "Subtotal";
      const taxTd = createEl("td", "", formatBillMoney(bill.taxAmount, bill.currencySymbol));
      taxTd.dataset.label = "Tax";
      const totalTd = createEl("td", "", formatBillMoney(bill.finalPayableAmount, bill.currencySymbol));
      totalTd.dataset.label = "Final Amount";

      const statusTd = createEl("td");
      statusTd.dataset.label = "Payment Status";
      const matchedPay = state.payments.find(
        (p) => p?.billId === bill.billId || (bill.orderId && p?.orderId === bill.orderId)
      );
      const statusText = bill.paymentStatus === "paid"
        ? `Paid (${matchedPay?.transactionRef || bill.paymentMethod})`
        : bill.paymentStatus === "refunded"
          ? "Refunded"
          : "Unpaid";
      statusTd.append(
        createEl(
          "span",
          `badge ${bill.paymentStatus === "paid" ? "badge-success" : bill.paymentStatus === "refunded" ? "badge-neutral" : "badge-warning"}`,
          statusText
        )
      );

      const dateTd = createEl("td", "", formatDateTime(bill.createdAt));
      dateTd.dataset.label = "Date & Time";

      const actionsTd = createEl("td");
      actionsTd.dataset.label = "Actions";
      const wrap = createEl("div", "sm-emp-actions");

      const printBtn = createEl("button", "btn btn-secondary btn-sm", "View / Print");
      printBtn.type = "button";
      printBtn.addEventListener("click", () => openPrintableBillModal(bill));
      wrap.append(printBtn);

      if (bill.paymentStatus !== "paid") {
        const payBtn = createEl("button", "btn btn-primary btn-sm", "Record Cash");
        payBtn.type = "button";
        payBtn.addEventListener("click", async () => {
          payBtn.disabled = true;
          try {
            await recordCashPaymentForBill(bill.billId);
            showToast({
              title: "Cash Payment Recorded",
              message: `${bill.billNumber} marked Paid.`,
              variant: "success",
            });
            await state.onRefresh?.(false);
          } catch (err) {
            showToast({
              title: "Payment Failed",
              message: err?.message || "Unable to record cash payment.",
              variant: "error",
            });
          } finally {
            payBtn.disabled = false;
          }
        });
        wrap.append(payBtn);
      }

      actionsTd.append(wrap);
      tr.append(idTh, ordTd, custTd, subTd, taxTd, totalTd, statusTd, dateTd, actionsTd);
      tbody.append(tr);
    });

    table.append(thead, tbody);
    wrapper.append(table);
    const pager = createPaginationBar({
      totalItems: filtered.length,
      currentPage,
      pageSize: 8,
      onPageChange: (next) => {
        state.page = next;
        renderBillsTable();
      },
    });
    tableMount.replaceChildren(wrapper, pager);
  };

  searchInput.addEventListener("input", () => {
    state.search = searchInput.value;
    state.page = 1;
    renderBillsTable();
  });
  statusSelect.addEventListener("change", () => {
    state.paymentStatus = statusSelect.value;
    state.page = 1;
    renderBillsTable();
  });
  dateInput.addEventListener("change", () => {
    state.date = dateInput.value;
    state.page = 1;
    renderBillsTable();
  });

  renderBillsTable();
  listCard.append(listHeader, toolbar, tableMount);

  const blocks = [headerCard];
  if (genCard) blocks.push(genCard);
  blocks.push(listCard);
  container.replaceChildren(...blocks);
}
