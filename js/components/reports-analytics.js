import {
  buildSalesReportCsv,
  computeComprehensiveReport,
} from "../utils/reports-analytics.js";
import { formatINR } from "../utils/super-master-analytics.js";
import { showToast } from "./toast.js";

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

/**
 * Renders the Step 16 Reports and Analytics module inside `#sm-view-reports`.
 */
export function renderReportsManagementModule(container, { snapshot, loading, onRefresh }) {
  if (!container) return;

  const state = container._smRepState || {
    preset: "monthly",
    startDate: "",
    endDate: "",
    onRefresh,
  };
  state.onRefresh = onRefresh;
  container._smRepState = state;

  const ordersCol = snapshot?.collections?.orders;
  const billsCol = snapshot?.collections?.bills;
  const payCol = snapshot?.collections?.payments;

  const orders = ordersCol?.ok ? ordersCol.items : [];
  const bills = billsCol?.ok ? billsCol.items : [];
  const payments = payCol?.ok ? payCol.items : [];

  const renderAll = () => {
    const report = computeComprehensiveReport(
      { orders, bills, payments },
      { preset: state.preset, startDate: state.startDate, endDate: state.endDate }
    );

    const dataOk = Boolean(ordersCol?.ok && payCol?.ok);

    // 1. Header & Date Filter Card
    const headerCard = createEl("article", "card");
    headerCard.style.display = "grid";
    headerCard.style.gap = "var(--space-4)";

    const header = createEl("div", "card-header");
    header.style.marginBlockEnd = "0";
    const hInfo = createEl("div");
    hInfo.append(
      createEl("h2", "", "Reports & Analytics"),
      createEl("p", "hint", "Verified business performance separating Sales Value from Actual Net Payments Collected, Pending Receivables, and Refunds.")
    );
    const actions = createEl("div", "sm-emp-actions");
    const refreshBtn = createEl("button", "btn btn-secondary btn-sm", "Refresh");
    refreshBtn.type = "button";
    refreshBtn.addEventListener("click", () => state.onRefresh?.(true));

    const csvBtn = createEl("button", "btn btn-primary btn-sm", "Export CSV");
    csvBtn.type = "button";
    csvBtn.disabled = loading || !report.valid || !dataOk;
    csvBtn.addEventListener("click", () => {
      const csv = buildSalesReportCsv(report);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `cafeorbit-report-${state.preset}.csv`;
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      showToast({ title: "CSV Exported", message: `Saved cafeorbit-report-${state.preset}.csv`, variant: "success" });
    });
    actions.append(refreshBtn, csvBtn);
    header.append(hInfo, actions);

    // Date Range Controls
    const toolbar = createEl("div", "sm-menu-toolbar");
    const presetSelect = createEl("select", "select-control");
    presetSelect.id = "sm-rep-preset";
    presetSelect.setAttribute("aria-label", "Report date range");
    [
      ["daily", "Daily (Today)"],
      ["weekly", "Weekly (Last 7 Days)"],
      ["monthly", "Monthly (This Month)"],
      ["yearly", "Yearly (This Year)"],
      ["custom", "Custom Date Range"],
      ["all", "All Time"],
    ].forEach(([v, l]) => {
      const opt = createEl("option", "", l);
      opt.value = v;
      presetSelect.append(opt);
    });
    presetSelect.value = state.preset;

    const startInput = createEl("input", "input-control");
    startInput.type = "date";
    startInput.id = "sm-rep-start";
    startInput.setAttribute("aria-label", "Custom start date");
    startInput.value = state.startDate;
    startInput.disabled = state.preset !== "custom";

    const endInput = createEl("input", "input-control");
    endInput.type = "date";
    endInput.id = "sm-rep-end";
    endInput.setAttribute("aria-label", "Custom end date");
    endInput.value = state.endDate;
    endInput.disabled = state.preset !== "custom";

    toolbar.append(presetSelect, startInput, endInput);

    presetSelect.addEventListener("change", () => {
      state.preset = presetSelect.value;
      renderAll();
    });
    startInput.addEventListener("change", () => {
      state.startDate = startInput.value;
      renderAll();
    });
    endInput.addEventListener("change", () => {
      state.endDate = endInput.value;
      renderAll();
    });

    const bodyMount = createEl("div");
    bodyMount.style.display = "grid";
    bodyMount.style.gap = "var(--space-4)";

    if (!report.valid) {
      const errBanner = createEl("div", "form-banner", report.error);
      errBanner.dataset.state = "error";
      bodyMount.replaceChildren(errBanner);
      headerCard.replaceChildren(header, toolbar, bodyMount);
      container.replaceChildren(headerCard);
      return;
    }

    const s = report.summary;

    // Business KPI Cards
    const kpiGrid = createEl("div", "sm-kpi-grid");
    [
      ["Total Sales Value", loading ? "..." : ordersCol?.ok ? formatINR(s.totalSales) : "Unavailable", "Non-cancelled order totals"],
      ["Net Payments Collected", loading ? "..." : payCol?.ok ? formatINR(s.netCollected) : "Unavailable", "Verified successful payments minus refunds"],
      ["Pending Payments", loading ? "..." : payCol?.ok && billsCol?.ok ? formatINR(s.pendingPaymentsAmount) : "Unavailable", "Unpaid bills / pending (not revenue)"],
      ["Refunds Issued", loading ? "..." : payCol?.ok ? formatINR(s.refundsTotal) : "Unavailable", "Recorded cash/verified refunds"],
      ["Total Orders", loading ? "..." : ordersCol?.ok ? String(s.totalOrders) : "Unavailable", `${s.completedOrders} completed · ${s.cancelledOrders} cancelled`],
      ["Average Order Value", loading ? "..." : ordersCol?.ok ? formatINR(s.averageOrderValue) : "Unavailable", "Total sales ÷ active orders"],
    ].forEach(([l, v, n]) => {
      const kpi = createEl("article", "kpi-card sm-kpi-card");
      kpi.append(
        createEl("span", "kpi-label", l),
        loading ? createEl("span", "sm-skeleton-block") : createEl("strong", "kpi-value", v),
        createEl("span", "kpi-delta", n)
      );
      kpiGrid.append(kpi);
    });

    headerCard.replaceChildren(header, toolbar, kpiGrid);

    // 2. Sales Financial Summary Table
    const salesCard = createEl("article", "card");
    salesCard.style.display = "grid";
    salesCard.style.gap = "var(--space-3)";
    salesCard.append(createEl("h3", "", "Financial Breakdown (Selected Period)"));
    if (loading) {
      salesCard.append(createEl("p", "hint", "Calculating financial summary from Cloud Firestore..."));
    } else if (!dataOk) {
      salesCard.append(
        createEl(
          "div",
          "sm-chart-empty",
          ordersCol?.error?.message || payCol?.error?.message || "Firestore read permission required."
        )
      );
    } else {
      const wrap = createEl("div", "table-wrapper");
      const tbl = createEl("table", "orbit-table");
      const tbody = createEl("tbody");
      [
        ["Gross Order Sales Value", formatINR(s.totalSales)],
        ["Number of Orders", String(s.totalOrders)],
        ["Average Order Value", formatINR(s.averageOrderValue)],
        ["Discounts Applied", formatINR(s.discountsTotal)],
        ["Taxes / Charges", formatINR(s.taxesTotal)],
        ["Gross Verified Payments", formatINR(s.grossCollected)],
        ["Refunds Deducted", formatINR(s.refundsTotal)],
        ["Net Collected Revenue", formatINR(s.netCollected)],
        ["Pending Unpaid Receivable", formatINR(s.pendingPaymentsAmount)],
      ].forEach(([label, val]) => {
        const r = createEl("tr");
        const th = createEl("th", "", label);
        th.scope = "row";
        const td = createEl("td", "", val);
        td.dataset.label = "Amount / Count";
        r.append(th, td);
        tbody.append(r);
      });
      tbl.append(tbody);
      wrap.append(tbl);
      salesCard.append(wrap);
    }

    // 3. Order Status & Payment Method Reports
    const splitGrid = createEl("div", "form-grid-2");

    const statusCard = createEl("article", "card");
    statusCard.style.display = "grid";
    statusCard.style.gap = "var(--space-3)";
    statusCard.append(createEl("h3", "", "Order Status Report"));
    if (loading || !ordersCol?.ok) {
      statusCard.append(createEl("p", "hint", loading ? "Loading..." : "Orders unavailable."));
    } else if (report.filteredOrders.length === 0) {
      statusCard.append(createEl("div", "sm-chart-empty", "No orders in the selected date range."));
    } else {
      const list = createEl("div", "notification-list");
      report.statusBreakdown.forEach((b) => {
        const row = createEl("div", "notification-item");
        row.style.display = "flex";
        row.style.justifyContent = "space-between";
        row.append(
          createEl("strong", "", `${b.label} (${b.count})`),
          createEl("span", "", formatINR(b.amount))
        );
        list.append(row);
      });
      statusCard.append(list);
    }

    const methodCard = createEl("article", "card");
    methodCard.style.display = "grid";
    methodCard.style.gap = "var(--space-3)";
    methodCard.append(createEl("h3", "", "Payment Method Collections & Top Items"));
    if (loading || !payCol?.ok) {
      methodCard.append(createEl("p", "hint", loading ? "Loading..." : "Payments unavailable."));
    } else {
      const mList = createEl("div", "notification-list");
      report.methodBreakdown.forEach((m) => {
        const row = createEl("div", "notification-item");
        row.style.display = "flex";
        row.style.justifyContent = "space-between";
        row.append(
          createEl("strong", "", `${m.label} (${m.count} tx)`),
          createEl("span", "", formatINR(m.netAmount))
        );
        mList.append(row);
      });
      methodCard.append(mList);

      if (report.topItems.length > 0) {
        methodCard.append(createEl("h4", "", "Top Selling Menu Items"));
        const iList = createEl("div", "notification-list");
        report.topItems.slice(0, 5).forEach((item) => {
          const row = createEl("div", "notification-item");
          row.style.display = "flex";
          row.style.justifyContent = "space-between";
          row.append(
            createEl("strong", "", `${item.name} (${item.quantity} sold)`),
            createEl("span", "", formatINR(item.revenue))
          );
          iList.append(row);
        });
        methodCard.append(iList);
      }
    }

    splitGrid.append(statusCard, methodCard);
    container.replaceChildren(headerCard, salesCard, splitGrid);
  };

  renderAll();
}
