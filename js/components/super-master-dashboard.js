import { fetchSuperMasterSnapshot } from "../services/super-master-service.js";
import {
  ORDER_STATUS_BUCKETS,
  computeOverviewMetrics,
  computeSalesAnalytics,
  filterAndSortOrders,
  formatINR,
  normalizeOrderStatus,
  extractOrderAmount,
  toDateSafe,
} from "../utils/super-master-analytics.js";
import { showToast } from "./toast.js";
import { renderEmployeeManagementModule } from "./employee-management.js";
import {
  renderCategoryManagementModule,
  renderMenuManagementModule,
} from "./menu-management.js";
import { renderInventoryManagementModule } from "./inventory-management.js";
import { renderSupplierManagementModule } from "./supplier-management.js";
import { renderOrderManagementModule } from "./order-management.js";
import { renderBillingManagementModule } from "./billing-management.js";
import { renderPaymentManagementModule } from "./payment-management.js";
import { renderCustomerManagementModule } from "./customer-management.js";
import { renderReportsManagementModule } from "./reports-analytics.js";
import {
  openNotificationDetailModal,
  renderNotificationManagementModule,
} from "./notification-management.js";
import { renderCafeSettingsModule } from "./cafe-settings-management.js";
import { filterNotifications } from "../utils/notification-validation.js";

const SVG_NS = "http://www.w3.org/2000/svg";

const SECTION_META = Object.freeze({
  dashboard: { title: "Super Master Dashboard", collectionKey: "orders" },
  orders: { title: "Orders Management", collectionKey: "orders" },
  "menu-management": {
    title: "Menu Management",
    collectionKey: "menu",
    summary: "Catalog pricing, veg/non-veg classification, availability toggles, and dish imagery.",
    planned: [
      "Create, edit, and archive CafeOrbit menu items stored in Firestore (`menu`).",
      "Upload verified food photography to Firebase Storage (`/menu/*`).",
      "Toggle live out-of-stock status reflected on the customer storefront.",
    ],
  },
  categories: {
    title: "Categories",
    collectionKey: "categories",
    summary: "Display order, taxonomy grouping, and storefront category banners.",
    planned: [
      "Manage category metadata in Firestore (`categories`).",
      "Upload category thumbnails to Firebase Storage (`/categories/*`).",
      "Reorder featured homepage categories dynamically.",
    ],
  },
  "employee-management": {
    title: "Employee Management",
    collectionKey: "employees",
    summary: "Chef and Cashier staff roster, active status, and role governance.",
    planned: [
      "Review staff profiles stored in Firestore (`employees`).",
      "Provision Chef and Cashier custom claims (`request.auth.token.role`) via trusted Cloud Functions / Admin SDK.",
      "Suspend or revoke employee dashboard access securely.",
    ],
  },
  inventory: {
    title: "Inventory",
    collectionKey: "inventory",
    summary: "Ingredient stock levels, unit tracking, and low-stock reorder thresholds.",
    planned: [
      "Track real-time ingredient quantities in Firestore (`inventory`).",
      "Flag items below minimum par stock levels automatically.",
      "Link menu recipes to stock deductions.",
    ],
  },
  suppliers: {
    title: "Suppliers",
    collectionKey: "suppliers",
    summary: "Coffee bean roasters, dairy vendors, and recurring supply contacts.",
    planned: [
      "Maintain supplier directory and lead times in Firestore (`suppliers`).",
      "Record incoming stock deliveries and vendor invoices.",
    ],
  },
  customers: {
    title: "Customers",
    collectionKey: "users",
    summary: "Registered customer accounts onboarded via Firebase Authentication.",
    planned: [
      "Inspect customer profiles (`users` with `role == 'user'`).",
      "Review order counts, lifetime spend, and account status.",
    ],
  },
  billing: {
    title: "Billing",
    collectionKey: "bills",
    summary: "Counter bills, tax breakdowns, and settled invoice records.",
    planned: [
      "Audit POS invoices generated in Firestore (`bills`).",
      "Filter daily counter settlements alongside Cashier operations.",
    ],
  },
  payments: {
    title: "Payments",
    collectionKey: "payments",
    summary: "Cash, card, and UPI payment transaction ledger.",
    planned: [
      "Inspect verified payment records in Firestore (`payments`).",
      "Reconcile payment methods against settled bills.",
    ],
  },
  reports: {
    title: "Reports",
    collectionKey: "orders",
    summary: "Operational revenue summaries, tax snapshots, and exportable statements.",
    planned: [
      "Generate date-ranged sales and item performance reports from `orders` and `bills`.",
      "Export CSV / printable accounting statements.",
    ],
  },
  notifications: {
    title: "Notifications",
    collectionKey: "notifications",
    summary: "Owner operational alerts, system warnings, and staff notices.",
    planned: [
      "Read targeted alerts from Firestore (`notifications`).",
      "Publish cafe-wide staff announcements in future backend steps.",
    ],
  },
  "cafe-settings": {
    title: "Cafe Settings",
    collectionKey: "cafeSettings",
    summary: "Storefront hours, tax rates, branding configuration, and owner security context.",
    planned: [
      "Update cafe profile, GST/tax configuration, and operating hours in Firestore (`cafeSettings`).",
      "Upload storefront branding assets to Firebase Storage (`/branding/*`).",
    ],
  },
});

const STATUS_BADGE_MAP = Object.freeze(
  Object.fromEntries(ORDER_STATUS_BUCKETS.map((b) => [b.key, b]))
);

const STATUS_DONUT_COLORS = Object.freeze({
  pending: "#D6A354",
  preparing: "#70452D",
  ready: "#3B2418",
  completed: "#1E6B40",
  cancelled: "#B92B21",
});

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

function createSvgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function formatDateShort(value) {
  const d = toDateSafe(value);
  if (!d) return "—";
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Initializes the full Step 6 Super Master Dashboard after `enforceProtectedDashboardAccess()`
 * confirms a verified `super_master` custom-claim session.
 */
export async function initSuperMasterDashboard(access) {
  const nav = document.getElementById("sm-section-nav");
  if (!nav || !access?.session) return;

  const { session } = access;
  const state = {
    activeSection: "dashboard",
    loading: true,
    snapshot: null,
    orderFilters: {
      search: "",
      status: "all",
      sort: "newest",
    },
  };

  const statusBanner = document.getElementById("sm-status-banner");
  const lastSyncedEl = document.getElementById("sm-last-synced");
  const kpiGrid = document.getElementById("sm-kpi-grid");
  const chartsGrid = document.getElementById("sm-charts-grid");
  const recentOrdersContainer = document.getElementById("sm-recent-orders-container");
  const moduleView = document.getElementById("sm-view-module");
  const employeesView = document.getElementById("sm-view-employees");
  const menuView = document.getElementById("sm-view-menu");
  const categoriesView = document.getElementById("sm-view-categories");
  const inventoryView = document.getElementById("sm-view-inventory");
  const suppliersView = document.getElementById("sm-view-suppliers");
  const billingView = document.getElementById("sm-view-billing");
  const paymentsView = document.getElementById("sm-view-payments");
  const customersView = document.getElementById("sm-view-customers");
  const reportsView = document.getElementById("sm-view-reports");
  const notificationsView = document.getElementById("sm-view-notifications");
  const cafeSettingsView = document.getElementById("sm-view-cafe-settings");
  const dashboardView = document.getElementById("sm-view-dashboard");
  const ordersView = document.getElementById("sm-view-orders");
  const dashHeading = document.getElementById("dash-heading");
  const globalSearch = document.getElementById("sm-global-search");
  const notifCountEl = document.getElementById("sm-notif-count");
  const notifPopoverList = document.getElementById("sm-notif-popover-list");

  const displayName =
    session.profile?.fullName || session.user.displayName || "Cafe Owner";
  const dropdownName = document.getElementById("sm-dropdown-name");
  const dropdownEmail = document.getElementById("sm-dropdown-email");
  if (dropdownName) dropdownName.textContent = displayName;
  if (dropdownEmail) dropdownEmail.textContent = session.user.email || "super_master";

  const closePopovers = () => {
    ["sm-notifications-popover", "sm-profile-popover"].forEach((id) => {
      const pop = document.getElementById(id);
      try {
        if (pop?.matches(":popover-open")) pop.hidePopover();
      } catch {
        // Ignore if popover API unsupported
      }
    });
  };

  const closeMobileSidebar = () => {
    const sidebar = document.getElementById("dashboard-sidebar");
    const backdrop = document.getElementById("sidebar-backdrop");
    const openBtn = document.getElementById("sidebar-open-btn");
    if (sidebar?.classList.contains("is-open")) {
      sidebar.classList.remove("is-open");
      if (backdrop) backdrop.hidden = true;
      if (openBtn) openBtn.setAttribute("aria-expanded", "false");
    }
  };

  const setBanner = (variant, message) => {
    if (!statusBanner) return;
    if (!message) {
      statusBanner.hidden = true;
      delete statusBanner.dataset.state;
      statusBanner.textContent = "";
      return;
    }
    statusBanner.hidden = false;
    statusBanner.dataset.state = variant;
    statusBanner.textContent = message;
  };

  const renderLoadingKpis = () => {
    if (!kpiGrid) return;
    const labels = [
      "Total Sales",
      "Total Orders",
      "Total Customers",
      "Total Employees",
      "Pending Orders",
      "Completed Orders",
    ];
    kpiGrid.replaceChildren(
      ...labels.map((label) => {
        const card = createEl("article", "kpi-card sm-kpi-card");
        card.append(
          createEl("span", "kpi-label", label),
          createEl("span", "sm-skeleton-block"),
          createEl("span", "kpi-delta", "Loading from Firestore...")
        );
        return card;
      })
    );
  };

  const renderKpis = () => {
    if (!kpiGrid) return;
    if (state.loading) {
      renderLoadingKpis();
      return;
    }

    const cols = state.snapshot?.collections || {};
    const metrics = computeOverviewMetrics(cols);
    const ordersOk = cols.orders?.ok;
    const billsOk = cols.bills?.ok;
    const usersOk = cols.users?.ok;
    const employeesOk = cols.employees?.ok;

    const cards = [
      {
        label: "Total Sales",
        value: ordersOk || billsOk ? formatINR(metrics.totalSales) : "Unavailable",
        note: ordersOk || billsOk ? `Derived from ${metrics.salesSourceLabel}` : "Firestore access unavailable",
      },
      {
        label: "Total Orders",
        value: ordersOk ? String(metrics.totalOrders) : "Unavailable",
        note: ordersOk ? "Live documents in orders" : "Could not read orders",
      },
      {
        label: "Total Customers",
        value: usersOk ? String(metrics.totalCustomers) : "Unavailable",
        note: usersOk ? "Registered customer accounts" : "Could not read users",
      },
      {
        label: "Total Employees",
        value: employeesOk ? String(metrics.totalEmployees) : "Unavailable",
        note: employeesOk ? "Active staff documents" : "Could not read employees",
      },
      {
        label: "Pending Orders",
        value: ordersOk ? String(metrics.pendingOrders) : "Unavailable",
        note: ordersOk ? "Pending, preparing, or ready" : "Could not read orders",
      },
      {
        label: "Completed Orders",
        value: ordersOk ? String(metrics.completedOrders) : "Unavailable",
        note: ordersOk ? "Delivered or settled orders" : "Could not read orders",
      },
    ];

    kpiGrid.replaceChildren(
      ...cards.map((c) => {
        const card = createEl("article", "kpi-card sm-kpi-card");
        card.append(
          createEl("span", "kpi-label", c.label),
          createEl("strong", "kpi-value", c.value),
          createEl("span", "kpi-delta", c.note)
        );
        return card;
      })
    );
  };

  const buildEmptyChartBox = (title, message) => {
    const box = createEl("div", "sm-chart-empty");
    box.append(createEl("strong", "", title), createEl("span", "", message));
    return box;
  };

  const renderBarChartSvg = (points, accentClass = "") => {
    const maxVal = Math.max(...points.map((p) => p.value), 1);
    const svg = createSvgEl("svg", {
      class: "sm-chart-svg",
      viewBox: `0 0 ${Math.max(points.length * 64, 320)} 200`,
      role: "img",
      "aria-label": "Sales revenue chart",
    });

    const width = Math.max(points.length * 64, 320);
    const padX = 20;
    const topY = 22;
    const baseY = 166;
    const plotHeight = baseY - topY;

    [0, 0.5, 1].forEach((ratio) => {
      const y = baseY - plotHeight * ratio;
      svg.append(
        createSvgEl("line", {
          x1: padX,
          y1: y,
          x2: width - padX,
          y2: y,
          class: "sm-chart-gridline",
        })
      );
    });

    const slotWidth = (width - padX * 2) / points.length;
    const barWidth = Math.min(34, Math.max(18, slotWidth * 0.55));

    points.forEach((point, idx) => {
      const cx = padX + slotWidth * idx + slotWidth / 2;
      const barHeight = point.value > 0 ? Math.max(6, (point.value / maxVal) * plotHeight) : 2;
      const y = baseY - barHeight;

      const rect = createSvgEl("rect", {
        x: (cx - barWidth / 2).toFixed(1),
        y: y.toFixed(1),
        width: barWidth.toFixed(1),
        height: barHeight.toFixed(1),
        rx: 5,
        class: `sm-chart-bar ${accentClass}`.trim(),
      });
      const tip = createSvgEl("title");
      tip.textContent = `${point.label}: ${formatINR(point.value)} (${point.count} orders)`;
      rect.append(tip);

      const xLabel = createSvgEl("text", {
        x: cx.toFixed(1),
        y: 186,
        "text-anchor": "middle",
        class: "sm-chart-axis-text",
      });
      xLabel.textContent = point.label;

      svg.append(rect, xLabel);
      if (point.value > 0) {
        const valLabel = createSvgEl("text", {
          x: cx.toFixed(1),
          y: Math.max(14, y - 6).toFixed(1),
          "text-anchor": "middle",
          class: "sm-chart-value-text",
        });
        valLabel.textContent = formatINR(point.value);
        svg.append(valLabel);
      }
    });

    return svg;
  };

  const renderDonutChart = (distribution) => {
    const wrap = createEl("div", "sm-donut-wrap");
    const svg = createSvgEl("svg", {
      viewBox: "0 0 140 140",
      width: 140,
      height: 140,
      role: "img",
      "aria-label": "Order status distribution chart",
    });

    const radius = 50;
    const circumference = 2 * Math.PI * radius;
    let offset = 0;

    distribution.segments.forEach((seg) => {
      if (seg.count <= 0) return;
      const slice = (seg.count / distribution.total) * circumference;
      const circle = createSvgEl("circle", {
        cx: 70,
        cy: 70,
        r: radius,
        fill: "transparent",
        stroke: STATUS_DONUT_COLORS[seg.key] || "#70452D",
        "stroke-width": 18,
        "stroke-dasharray": `${slice.toFixed(2)} ${circumference.toFixed(2)}`,
        "stroke-dashoffset": (-offset).toFixed(2),
        transform: "rotate(-90 70 70)",
      });
      offset += slice;
      svg.append(circle);
    });

    const centerCount = createSvgEl("text", {
      x: 70,
      y: 68,
      "text-anchor": "middle",
      class: "sm-chart-value-text",
      "font-size": "18",
    });
    centerCount.textContent = String(distribution.total);
    const centerSub = createSvgEl("text", {
      x: 70,
      y: 84,
      "text-anchor": "middle",
      class: "sm-chart-axis-text",
    });
    centerSub.textContent = "Orders";
    svg.append(centerCount, centerSub);

    const legend = createEl("ul", "sm-legend-list");
    distribution.segments.forEach((seg) => {
      const li = createEl("li", "sm-legend-item");
      const left = createEl("span", "sm-legend-label");
      const swatch = createEl("span", "sm-legend-swatch");
      swatch.style.backgroundColor = STATUS_DONUT_COLORS[seg.key] || "#70452D";
      left.append(swatch, document.createTextNode(seg.label));
      const pct = distribution.total > 0 ? Math.round((seg.count / distribution.total) * 100) : 0;
      li.append(left, createEl("strong", "", `${seg.count} (${pct}%)`));
      legend.append(li);
    });

    wrap.append(svg, legend);
    return wrap;
  };

  const renderBestSellingList = (items) => {
    const maxQty = Math.max(...items.map((i) => i.quantity), 1);
    const list = createEl("ul", "sm-hbar-list");
    items.forEach((item) => {
      const li = createEl("li", "sm-hbar-row");
      const meta = createEl("div", "sm-hbar-meta");
      meta.append(
        createEl("strong", "", item.name),
        createEl("span", "", `${item.quantity} sold · ${formatINR(item.revenue)}`)
      );
      const track = createEl("div", "sm-hbar-track");
      const fill = createEl("div", "sm-hbar-fill");
      fill.style.inlineSize = `${Math.max(6, Math.round((item.quantity / maxQty) * 100))}%`;
      track.append(fill);
      li.append(meta, track);
      list.append(li);
    });
    return list;
  };

  const renderCharts = () => {
    if (!chartsGrid) return;
    const ordersCol = state.snapshot?.collections?.orders;
    const analytics = computeSalesAnalytics(ordersCol?.items || []);

    const chartSpecs = [
      {
        title: "Daily Sales",
        subtitle: "Last 7 days",
        hasData: ordersCol?.ok && analytics.dailySales.hasData,
        render: () => renderBarChartSvg(analytics.dailySales.points),
      },
      {
        title: "Weekly Sales",
        subtitle: "Last 4 weeks",
        hasData: ordersCol?.ok && analytics.weeklySales.hasData,
        render: () => renderBarChartSvg(analytics.weeklySales.points, "sm-chart-bar-warm"),
      },
      {
        title: "Monthly Sales",
        subtitle: "Last 6 months",
        hasData: ordersCol?.ok && analytics.monthlySales.hasData,
        render: () => renderBarChartSvg(analytics.monthlySales.points, "sm-chart-bar-gold"),
      },
      {
        title: "Order Status Distribution",
        subtitle: "All order states",
        hasData: ordersCol?.ok && analytics.statusDistribution.hasData,
        render: () => renderDonutChart(analytics.statusDistribution),
      },
      {
        title: "Best-Selling Menu Items",
        subtitle: "Top items by units sold",
        hasData: ordersCol?.ok && analytics.bestSellingItems.hasData,
        render: () => renderBestSellingList(analytics.bestSellingItems.items),
      },
    ];

    chartsGrid.replaceChildren(
      ...chartSpecs.map((spec) => {
        const card = createEl("article", "card sm-chart-card");
        const header = createEl("div", "card-header");
        header.style.marginBlockEnd = "0";
        header.append(createEl("h3", "", spec.title), createEl("span", "badge badge-neutral", spec.subtitle));

        const body = createEl("div", "sm-chart-body");
        if (state.loading) {
          body.append(buildEmptyChartBox("Loading Chart Data", "Reading live order records from Firestore..."));
        } else if (!ordersCol?.ok) {
          body.append(buildEmptyChartBox("Firestore Access Unavailable", ordersCol?.error?.message || "Unable to load orders."));
        } else if (!spec.hasData) {
          body.append(buildEmptyChartBox("No Sales Data Yet", "This chart updates automatically once matching Firestore orders exist."));
        } else {
          body.append(spec.render());
        }

        card.append(header, body);
        return card;
      })
    );
  };

  const renderOrdersPanel = (container, { limit = null, captionText = "Recent Orders" } = {}) => {
    if (!container) return;

    if (state.loading) {
      container.replaceChildren(createEl("p", "hint", "Loading orders from Cloud Firestore..."));
      return;
    }

    const ordersCol = state.snapshot?.collections?.orders;
    if (!ordersCol?.ok) {
      container.replaceChildren(
        createEl("div", "sm-chart-empty", ordersCol?.error?.message || "Unable to load orders.")
      );
      return;
    }

    const toolbar = createEl("div", "sm-orders-toolbar");
    const searchInput = createEl("input", "input-control");
    searchInput.type = "search";
    searchInput.placeholder = "Search by order ID, customer, or item...";
    searchInput.setAttribute("aria-label", "Search orders");
    searchInput.value = state.orderFilters.search;

    const statusSelect = createEl("select", "select-control");
    statusSelect.setAttribute("aria-label", "Filter orders by status");
    [
      ["all", "All Statuses"],
      ...ORDER_STATUS_BUCKETS.map((b) => [b.key, b.label]),
    ].forEach(([val, label]) => {
      const opt = createEl("option", "", label);
      opt.value = val;
      statusSelect.append(opt);
    });
    statusSelect.value = state.orderFilters.status;

    const sortSelect = createEl("select", "select-control");
    sortSelect.setAttribute("aria-label", "Sort orders");
    [
      ["newest", "Newest First"],
      ["oldest", "Oldest First"],
      ["amount-desc", "Highest Amount"],
      ["amount-asc", "Lowest Amount"],
    ].forEach(([val, label]) => {
      const opt = createEl("option", "", label);
      opt.value = val;
      sortSelect.append(opt);
    });
    sortSelect.value = state.orderFilters.sort;

    toolbar.append(searchInput, statusSelect, sortSelect);

    const tableMount = createEl("div");
    const renderRows = () => {
      const matched = filterAndSortOrders(ordersCol.items, state.orderFilters);
      const visible = limit ? matched.slice(0, limit) : matched;

      if (visible.length === 0) {
        const emptyMsg = ordersCol.items.length === 0
          ? "No orders recorded in Cloud Firestore yet."
          : "No orders match your current search or filter.";
        tableMount.replaceChildren(buildEmptyChartBox("No Matching Orders", emptyMsg));
        return;
      }

      const wrapper = createEl("div", "table-wrapper");
      wrapper.tabIndex = 0;
      wrapper.setAttribute("role", "region");
      wrapper.setAttribute("aria-label", captionText);

      const table = createEl("table", "orbit-table");
      table.append(createEl("caption", "", `${captionText} (${visible.length} of ${matched.length})`));

      const thead = createEl("thead");
      const headRow = createEl("tr");
      ["Order ID", "Customer", "Items", "Total", "Status", "Date"].forEach((col) => {
        const th = createEl("th", "", col);
        th.scope = "col";
        headRow.append(th);
      });
      thead.append(headRow);

      const tbody = createEl("tbody");
      visible.forEach((order) => {
        const tr = createEl("tr");
        const orderNum = order.orderNumber || `#${String(order.id || "").slice(0, 8)}`;
        const th = createEl("th", "", orderNum);
        th.scope = "row";

        const customer = order.customerName || order.customerEmail || "Guest Customer";
        const itemCount = Array.isArray(order.items)
          ? order.items.reduce((sum, i) => sum + (Number(i?.quantity ?? i?.qty ?? 1) || 1), 0)
          : 0;
        const itemsSummary = itemCount > 0 ? `${itemCount} item${itemCount === 1 ? "" : "s"}` : "—";
        const amountStr = formatINR(extractOrderAmount(order));

        const statusKey = normalizeOrderStatus(order.status);
        const badgeInfo = STATUS_BADGE_MAP[statusKey] || STATUS_BADGE_MAP.pending;
        const statusTd = createEl("td");
        statusTd.dataset.label = "Status";
        statusTd.append(createEl("span", `badge ${badgeInfo.badgeClass}`, badgeInfo.label));

        const customerTd = createEl("td", "", customer);
        customerTd.dataset.label = "Customer";
        const itemsTd = createEl("td", "", itemsSummary);
        itemsTd.dataset.label = "Items";
        const totalTd = createEl("td", "", amountStr);
        totalTd.dataset.label = "Total";
        const dateTd = createEl("td", "", formatDateShort(order.createdAt || order.orderedAt || order.updatedAt));
        dateTd.dataset.label = "Date";

        tr.append(th, customerTd, itemsTd, totalTd, statusTd, dateTd);
        tbody.append(tr);
      });

      table.append(thead, tbody);
      wrapper.append(table);
      tableMount.replaceChildren(wrapper);
    };

    searchInput.addEventListener("input", () => {
      state.orderFilters.search = searchInput.value;
      if (globalSearch && globalSearch.value !== searchInput.value) {
        globalSearch.value = searchInput.value;
      }
      renderRows();
    });

    statusSelect.addEventListener("change", () => {
      state.orderFilters.status = statusSelect.value;
      renderRows();
    });

    sortSelect.addEventListener("change", () => {
      state.orderFilters.sort = sortSelect.value;
      renderRows();
    });

    renderRows();
    container.replaceChildren(toolbar, tableMount);
  };

  const renderNotificationsPopover = () => {
    if (!notifPopoverList || !notifCountEl) return;
    if (state.loading) {
      notifCountEl.hidden = true;
      notifPopoverList.replaceChildren(createEl("p", "hint", "Loading Firestore notifications..."));
      return;
    }

    const col = state.snapshot?.collections?.notifications;
    if (!col?.ok) {
      notifCountEl.hidden = true;
      notifPopoverList.replaceChildren(createEl("p", "hint", col?.error?.message || "Unable to load notifications."));
      return;
    }

    const items = filterNotifications(col.items, {
      currentUid: session.user.uid,
      category: "all",
      unreadOnly: false,
    });
    const unreadItems = items.filter((n) => !n.isRead);
    notifCountEl.hidden = unreadItems.length === 0;
    notifCountEl.textContent = String(unreadItems.length);

    if (items.length === 0) {
      notifPopoverList.replaceChildren(createEl("p", "hint", "No notifications recorded in Firestore yet."));
      return;
    }

    notifPopoverList.replaceChildren(
      ...items.slice(0, 5).map((item) => {
        const row = createEl("div", "notification-item");
        row.style.cursor = "pointer";
        row.style.opacity = item.isRead ? "0.78" : "1";
        row.append(
          createEl("strong", "", `${item.title}${item.isRead ? "" : " (Unread)"}`),
          createEl("span", "", item.message || "Notification recorded in Firestore.")
        );
        row.addEventListener("click", () => {
          openNotificationDetailModal(item, {
            onMarkedRead: () => refreshSnapshot(true),
          });
        });
        return row;
      })
    );
  };

  const renderModuleSection = (sectionKey) => {
    if (!moduleView) return;
    const meta = SECTION_META[sectionKey];
    if (!meta) return;

    const col = state.snapshot?.collections?.[meta.collectionKey];
    const card = createEl("article", "card sm-coming-soon");

    const header = createEl("div", "card-header");
    header.style.marginBlockEnd = "0";
    const titleWrap = createEl("div");
    titleWrap.append(
      createEl("span", "badge badge-gold", "Coming Soon · Next Step"),
      createEl("h2", "", meta.title)
    );
    titleWrap.lastChild.style.marginBlockStart = "var(--space-2)";
    const refreshBtn = createEl("button", "btn btn-secondary btn-sm", "Refresh Snapshot");
    refreshBtn.type = "button";
    refreshBtn.addEventListener("click", () => refreshSnapshot(true));
    header.append(titleWrap, refreshBtn);

    const facts = createEl("div", "sm-module-facts");
    const countText = state.loading
      ? "Loading..."
      : col?.ok
        ? `${col.items.length} record${col.items.length === 1 ? "" : "s"}`
        : "Unavailable";
    const statusText = state.loading
      ? "Checking Firestore..."
      : col?.ok
        ? "Connected"
        : col?.error?.code || "Error";

    const f1 = createEl("div", "sm-module-fact");
    f1.append(createEl("span", "", `Firestore Collection (${meta.collectionKey})`), createEl("strong", "", countText));
    const f2 = createEl("div", "sm-module-fact");
    f2.append(createEl("span", "", "Sync Status"), createEl("strong", "", statusText));
    facts.append(f1, f2);

    if (sectionKey === "cafe-settings") {
      const f3 = createEl("div", "sm-module-fact");
      f3.append(createEl("span", "", "Verified Owner UID"), createEl("strong", "", session.user.uid.slice(0, 12)));
      facts.append(f3);
    }

    const summary = createEl("p", "", meta.summary);

    const notice = createEl("div", "sm-chart-empty");
    if (!state.loading && col && !col.ok) {
      notice.append(
        createEl("strong", "", "Firestore Read Notice"),
        createEl("span", "", col.error?.message || "Unable to read this collection.")
      );
    } else if (sectionKey === "notifications" && col?.ok && col.items.length > 0) {
      const list = createEl("div", "notification-list");
      col.items.slice(0, 10).forEach((n) => {
        const row = createEl("div", "notification-item");
        row.append(
          createEl("strong", "", n.title || "Notification"),
          createEl("span", "", n.message || n.body || formatDateShort(n.createdAt))
        );
        list.append(row);
      });
      card.append(header, summary, facts, list);
      moduleView.replaceChildren(card);
      return;
    } else {
      notice.append(
        createEl("strong", "", `${meta.title} Controls Coming Soon`),
        createEl("span", "", "Interactive create, update, and workflow actions for this module will be added in upcoming steps without fake placeholder mutations.")
      );
    }

    const roadmap = createEl("ul", "role-features");
    (meta.planned || []).forEach((line) => {
      roadmap.append(createEl("li", "", line));
    });

    card.append(header, summary, facts, notice, roadmap);
    moduleView.replaceChildren(card);
  };

  const renderActiveView = () => {
    const key = state.activeSection;
    const meta = SECTION_META[key] || SECTION_META.dashboard;
    if (dashHeading) dashHeading.textContent = meta.title;

    nav.querySelectorAll("[data-sm-nav]").forEach((link) => {
      const isCurrent = link.dataset.smNav === key;
      if (isCurrent) {
        link.setAttribute("aria-current", "page");
      } else {
        link.removeAttribute("aria-current");
      }
    });

    if (dashboardView) dashboardView.hidden = key !== "dashboard";
    if (ordersView) ordersView.hidden = key !== "orders";
    if (employeesView) employeesView.hidden = key !== "employee-management";
    if (menuView) menuView.hidden = key !== "menu-management";
    if (categoriesView) categoriesView.hidden = key !== "categories";
    if (inventoryView) inventoryView.hidden = key !== "inventory";
    if (suppliersView) suppliersView.hidden = key !== "suppliers";
    if (billingView) billingView.hidden = key !== "billing";
    if (paymentsView) paymentsView.hidden = key !== "payments";
    if (customersView) customersView.hidden = key !== "customers";
    if (reportsView) reportsView.hidden = key !== "reports";
    if (notificationsView) notificationsView.hidden = key !== "notifications";
    if (cafeSettingsView) cafeSettingsView.hidden = key !== "cafe-settings";
    if (moduleView) {
      moduleView.hidden =
        key === "dashboard" ||
        key === "orders" ||
        key === "employee-management" ||
        key === "menu-management" ||
        key === "categories" ||
        key === "inventory" ||
        key === "suppliers" ||
        key === "billing" ||
        key === "payments" ||
        key === "customers" ||
        key === "reports" ||
        key === "notifications" ||
        key === "cafe-settings";
    }

    if (key === "dashboard") {
      renderKpis();
      renderCharts();
      renderOrdersPanel(recentOrdersContainer, { limit: 8, captionText: "Recent Orders" });
    } else if (key === "orders") {
      renderOrderManagementModule(ordersView, {
        snapshot: state.snapshot,
        loading: state.loading,
        session,
        onRefresh: refreshSnapshot,
      });
    } else if (key === "employee-management") {
      renderEmployeeManagementModule(employeesView, {
        snapshot: state.snapshot,
        loading: state.loading,
        onRefresh: refreshSnapshot,
      });
    } else if (key === "menu-management") {
      renderMenuManagementModule(menuView, {
        snapshot: state.snapshot,
        loading: state.loading,
        onRefresh: refreshSnapshot,
        onOpenCategories: () => switchSection("categories"),
      });
    } else if (key === "categories") {
      renderCategoryManagementModule(categoriesView, {
        snapshot: state.snapshot,
        loading: state.loading,
        onRefresh: refreshSnapshot,
      });
    } else if (key === "inventory") {
      renderInventoryManagementModule(inventoryView, {
        snapshot: state.snapshot,
        loading: state.loading,
        onRefresh: refreshSnapshot,
      });
    } else if (key === "suppliers") {
      renderSupplierManagementModule(suppliersView, {
        snapshot: state.snapshot,
        loading: state.loading,
        onRefresh: refreshSnapshot,
      });
    } else if (key === "billing") {
      renderBillingManagementModule(billingView, {
        snapshot: state.snapshot,
        loading: state.loading,
        onRefresh: refreshSnapshot,
        allowGenerate: true,
      });
    } else if (key === "payments") {
      renderPaymentManagementModule(paymentsView, {
        snapshot: state.snapshot,
        loading: state.loading,
        session,
        onRefresh: refreshSnapshot,
      });
    } else if (key === "customers") {
      renderCustomerManagementModule(customersView, {
        snapshot: state.snapshot,
        loading: state.loading,
        session,
        onRefresh: refreshSnapshot,
      });
    } else if (key === "reports") {
      renderReportsManagementModule(reportsView, {
        snapshot: state.snapshot,
        loading: state.loading,
        onRefresh: refreshSnapshot,
      });
    } else if (key === "notifications") {
      renderNotificationManagementModule(notificationsView, {
        snapshot: state.snapshot,
        loading: state.loading,
        session,
        onRefresh: refreshSnapshot,
      });
    } else if (key === "cafe-settings") {
      renderCafeSettingsModule(cafeSettingsView, {
        snapshot: state.snapshot,
        loading: state.loading,
        session,
        onRefresh: refreshSnapshot,
      });
    } else {
      renderModuleSection(key);
    }
  };

  const switchSection = (sectionKey, { updateHash = true, moveFocus = true } = {}) => {
    const targetKey = Object.hasOwn(SECTION_META, sectionKey) ? sectionKey : "dashboard";
    state.activeSection = targetKey;
    if (updateHash && window.location.hash !== `#${targetKey}`) {
      history.replaceState(null, "", `#${targetKey}`);
    }
    closePopovers();
    closeMobileSidebar();
    renderActiveView();
    if (moveFocus) dashHeading?.focus({ preventScroll: true });
  };

  const refreshSnapshot = async (announce = false) => {
    state.loading = true;
    renderActiveView();
    renderNotificationsPopover();

    try {
      const snapshot = await fetchSuperMasterSnapshot();
      state.snapshot = snapshot;
      state.loading = false;

      if (lastSyncedEl) {
        lastSyncedEl.textContent = `Last synced ${snapshot.fetchedAt.toLocaleTimeString("en-IN")}`;
      }

      if (snapshot.errors.length > 0) {
        const firstMsg = snapshot.errors[0].message;
        setBanner(
          "error",
          `Firestore read issue on ${snapshot.errors.length} collection(s): ${firstMsg}`
        );
      } else {
        setBanner("", "");
      }

      if (announce) {
        showToast({
          title: "Firestore Synced",
          message: snapshot.errors.length
            ? `Synced with ${snapshot.errors.length} permission/network warning(s).`
            : "Live CafeOrbit metrics refreshed from Cloud Firestore.",
          variant: snapshot.errors.length ? "warning" : "success",
        });
      }
    } catch (err) {
      state.loading = false;
      setBanner("error", err?.message || "Failed to load Cloud Firestore dashboard data.");
    }

    renderActiveView();
    renderNotificationsPopover();
  };

  nav.querySelectorAll("[data-sm-nav]").forEach((link) => {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      switchSection(link.dataset.smNav);
    });
  });

  document.querySelectorAll("[data-sm-jump]").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchSection(btn.dataset.smJump);
    });
  });

  document.getElementById("sm-refresh-btn")?.addEventListener("click", () => refreshSnapshot(true));
  document.querySelectorAll("[data-sm-refresh]").forEach((btn) => {
    btn.addEventListener("click", () => refreshSnapshot(true));
  });

  globalSearch?.addEventListener("input", () => {
    state.orderFilters.search = globalSearch.value;
    if (state.activeSection === "dashboard") {
      renderOrdersPanel(recentOrdersContainer, { limit: 8, captionText: "Recent Orders" });
    } else if (state.activeSection === "orders") {
      const ordSearch = document.getElementById("sm-orders-search");
      if (ordSearch && ordSearch.value !== globalSearch.value) {
        ordSearch.value = globalSearch.value;
        ordSearch.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } else if (state.activeSection === "employee-management") {
      const empSearch = document.getElementById("sm-emp-search");
      if (empSearch && empSearch.value !== globalSearch.value) {
        empSearch.value = globalSearch.value;
        empSearch.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } else if (state.activeSection === "menu-management") {
      const menuSearch = document.getElementById("sm-menu-search");
      if (menuSearch && menuSearch.value !== globalSearch.value) {
        menuSearch.value = globalSearch.value;
        menuSearch.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } else if (state.activeSection === "categories") {
      const catSearch = document.getElementById("sm-cat-search");
      if (catSearch && catSearch.value !== globalSearch.value) {
        catSearch.value = globalSearch.value;
        catSearch.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } else if (state.activeSection === "inventory") {
      const invSearch = document.getElementById("sm-inv-search");
      if (invSearch && invSearch.value !== globalSearch.value) {
        invSearch.value = globalSearch.value;
        invSearch.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } else if (state.activeSection === "suppliers") {
      const supSearch = document.getElementById("sm-sup-search");
      if (supSearch && supSearch.value !== globalSearch.value) {
        supSearch.value = globalSearch.value;
        supSearch.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } else if (state.activeSection === "billing") {
      const billSearch = document.getElementById("sm-bill-search");
      if (billSearch && billSearch.value !== globalSearch.value) {
        billSearch.value = globalSearch.value;
        billSearch.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } else if (state.activeSection === "payments") {
      const paySearch = document.getElementById("sm-pay-search");
      if (paySearch && paySearch.value !== globalSearch.value) {
        paySearch.value = globalSearch.value;
        paySearch.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } else if (state.activeSection === "customers") {
      const custSearch = document.getElementById("sm-cust-search");
      if (custSearch && custSearch.value !== globalSearch.value) {
        custSearch.value = globalSearch.value;
        custSearch.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } else if (state.activeSection === "notifications") {
      const notifSearch = document.getElementById("sm-notif-search");
      if (notifSearch && notifSearch.value !== globalSearch.value) {
        notifSearch.value = globalSearch.value;
        notifSearch.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
  });

  globalSearch?.addEventListener("keydown", (event) => {
    if (
      event.key === "Enter" &&
      state.activeSection !== "orders" &&
      state.activeSection !== "dashboard" &&
      state.activeSection !== "employee-management" &&
      state.activeSection !== "menu-management" &&
      state.activeSection !== "categories" &&
      state.activeSection !== "inventory" &&
      state.activeSection !== "suppliers" &&
      state.activeSection !== "billing" &&
      state.activeSection !== "payments" &&
      state.activeSection !== "customers" &&
      state.activeSection !== "notifications"
    ) {
      event.preventDefault();
      switchSection("orders");
    }
  });

  window.addEventListener("hashchange", () => {
    const hashKey = window.location.hash.replace(/^#/, "");
    if (hashKey && Object.hasOwn(SECTION_META, hashKey) && hashKey !== state.activeSection) {
      switchSection(hashKey, { updateHash: false, moveFocus: false });
    }
  });

  const initialHash = window.location.hash.replace(/^#/, "");
  if (initialHash && Object.hasOwn(SECTION_META, initialHash)) {
    state.activeSection = initialHash;
  }

  await refreshSnapshot(false);
}
