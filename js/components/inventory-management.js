import {
  INVENTORY_CATEGORIES,
  computeInventoryMetrics,
  filterInventoryItems,
  sortInventoryTransactions,
  validateStockMovementDraft,
} from "../utils/inventory-validation.js";
import {
  normalizeSupplierRecord,
  resolveSupplierForInventoryItem,
} from "../utils/supplier-validation.js";
import { formatINR, toDateSafe } from "../utils/super-master-analytics.js";
import { attachFieldValidators, validateFormAndFocus } from "../utils/validation.js";
import {
  archiveInventoryItemRecord,
  recordStockMovement,
  saveInventoryItemRecord,
} from "../services/inventory-service.js";
import { showToast } from "./toast.js";

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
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

/**
 * Renders the Super Master Inventory Management module (`#sm-view-inventory`):
 * - 4 Firestore-backed KPI cards
 * - Low-stock / Out-of-stock alert section
 * - Searchable/filterable inventory items table (with Stock In, Stock Out, Edit, Archive)
 * - Transactional audit log table (`inventoryTransactions`)
 */
export function renderInventoryManagementModule(container, { snapshot, loading, onRefresh }) {
  if (!container) return;

  const state = container._smInvState || {
    search: "",
    category: "all",
    status: "all",
    items: [],
    transactions: [],
    suppliers: [],
    onRefresh,
  };
  const invCol = snapshot?.collections?.inventory;
  const txCol = snapshot?.collections?.inventoryTransactions;
  const supCol = snapshot?.collections?.suppliers;

  state.items = invCol?.ok ? invCol.items : [];
  state.transactions = txCol?.ok ? sortInventoryTransactions(txCol.items) : [];
  state.suppliers = supCol?.ok ? supCol.items : [];
  state.onRefresh = onRefresh;
  container._smInvState = state;

  bindInventoryDialogsOnce(state);

  const metrics = computeInventoryMetrics(state.items);

  // 1. Overview Header & 4 KPI Cards
  const headerCard = createEl("article", "card");
  headerCard.style.display = "grid";
  headerCard.style.gap = "var(--space-4)";

  const header = createEl("div", "card-header");
  header.style.marginBlockEnd = "0";
  const headerInfo = createEl("div");
  headerInfo.append(
    createEl("h2", "", "Inventory Management"),
    createEl("p", "hint", "Track real ingredient stock levels, valuation, restock alerts, and atomic Stock In / Stock Out audit history.")
  );
  const headerActions = createEl("div", "sm-emp-actions");
  const refreshBtn = createEl("button", "btn btn-secondary btn-sm", "Refresh");
  refreshBtn.type = "button";
  refreshBtn.addEventListener("click", () => state.onRefresh?.(true));

  const addBtn = createEl("button", "btn btn-primary btn-sm", "Add Inventory Item");
  addBtn.type = "button";
  addBtn.id = "sm-open-add-inventory-btn";
  addBtn.addEventListener("click", () => openInventoryItemDialog(null, state));

  headerActions.append(refreshBtn, addBtn);
  header.append(headerInfo, headerActions);

  const kpiGrid = createEl("div", "sm-kpi-grid");
  const kpiSpecs = [
    ["Total Inventory Items", loading ? "..." : invCol?.ok ? String(metrics.totalItems) : "Unavailable", "Active non-archived SKUs"],
    ["Total Stock Value", loading ? "..." : invCol?.ok ? formatINR(metrics.totalStockValue) : "Unavailable", "Quantity × Unit purchase price"],
    ["Low Stock Items", loading ? "..." : invCol?.ok ? String(metrics.lowStockItems) : "Unavailable", "At or below minimum threshold"],
    ["Out of Stock Items", loading ? "..." : invCol?.ok ? String(metrics.outOfStockItems) : "Unavailable", "Zero available balance"],
  ];
  kpiSpecs.forEach(([label, val, note]) => {
    const kpi = createEl("article", "kpi-card sm-kpi-card");
    kpi.append(
      createEl("span", "kpi-label", label),
      loading
        ? createEl("span", "sm-skeleton-block")
        : createEl("strong", "kpi-value", val),
      createEl("span", "kpi-delta", note)
    );
    kpiGrid.append(kpi);
  });

  headerCard.append(header, kpiGrid);

  // 2. Stock Alerts Section
  const alertsCard = createEl("article", "card");
  alertsCard.style.display = "grid";
  alertsCard.style.gap = "var(--space-3)";
  const alertHeader = createEl("div", "card-header");
  alertHeader.style.marginBlockEnd = "0";
  alertHeader.append(
    createEl("h3", "", "Restock Alerts"),
    createEl(
      "span",
      `badge ${metrics.alertItems.length > 0 ? "badge-warning" : "badge-success"}`,
      loading
        ? "Checking..."
        : invCol?.ok
          ? `${metrics.alertItems.length} Alert${metrics.alertItems.length === 1 ? "" : "s"}`
          : "Unavailable"
    )
  );
  alertsCard.append(alertHeader);

  if (loading) {
    alertsCard.append(createEl("p", "hint", "Checking Cloud Firestore stock thresholds..."));
  } else if (!invCol?.ok) {
    alertsCard.append(
      createEl("div", "sm-chart-empty", invCol?.error?.message || "Firestore read permission required.")
    );
  } else if (metrics.alertItems.length === 0) {
    alertsCard.append(
      createEl(
        "p",
        "hint",
        metrics.totalItems === 0
          ? "No inventory items recorded in Firestore yet."
          : "All active inventory items are currently above minimum stock quantities."
      )
    );
  } else {
    const alertList = createEl("div", "notification-list");
    metrics.alertItems.forEach((item) => {
      const row = createEl("div", "notification-item");
      row.style.display = "flex";
      row.style.flexWrap = "wrap";
      row.style.alignItems = "center";
      row.style.justifyContent = "space-between";
      row.style.gap = "var(--space-2)";

      const info = createEl("div");
      info.append(
        createEl("strong", "", `${item.name} (${item.sku})`),
        createEl(
          "div",
          "hint",
          `Current: ${item.currentQuantity} ${item.unit} · Minimum: ${item.minStockQuantity} ${item.unit}`
        )
      );

      const right = createEl("div", "sm-emp-actions");
      right.append(createEl("span", `badge ${item.status.badgeClass}`, item.status.label));
      const restockBtn = createEl("button", "btn btn-primary btn-sm", "Stock In");
      restockBtn.type = "button";
      restockBtn.addEventListener("click", () => openStockMovementDialog(item, "stock_in"));
      right.append(restockBtn);

      row.append(info, right);
      alertList.append(row);
    });
    alertsCard.append(alertList);
  }

  // 3. Inventory Table Card (Search & Filters + Items Table)
  const dirCard = createEl("article", "card");
  dirCard.style.display = "grid";
  dirCard.style.gap = "var(--space-4)";
  const dirHeader = createEl("div", "card-header");
  dirHeader.style.marginBlockEnd = "0";
  dirHeader.append(
    createEl("h3", "", "Inventory Directory"),
    createEl("span", "badge badge-neutral", "Firestore: inventory")
  );

  const toolbar = createEl("div", "sm-emp-toolbar");
  const searchInput = createEl("input", "input-control");
  searchInput.type = "search";
  searchInput.id = "sm-inv-search";
  searchInput.placeholder = "Search item name, SKU, category, or supplier...";
  searchInput.setAttribute("aria-label", "Search inventory items");
  searchInput.value = state.search;

  const categoryChoices = [
    ...new Set([
      ...INVENTORY_CATEGORIES,
      ...state.items.map((i) => i?.category).filter(Boolean),
    ]),
  ];
  const catSelect = createEl("select", "select-control");
  catSelect.id = "sm-inv-category-filter";
  catSelect.setAttribute("aria-label", "Filter inventory by category");
  const allCat = createEl("option", "", "All Categories");
  allCat.value = "all";
  catSelect.append(allCat);
  categoryChoices.forEach((catName) => {
    const opt = createEl("option", "", catName);
    opt.value = catName;
    catSelect.append(opt);
  });
  catSelect.value = state.category;

  const statusSelect = createEl("select", "select-control");
  statusSelect.id = "sm-inv-status-filter";
  statusSelect.setAttribute("aria-label", "Filter inventory by stock status");
  [
    ["all", "Active (All Statuses)"],
    ["in_stock", "In Stock"],
    ["low_stock", "Low Stock"],
    ["out_of_stock", "Out of Stock"],
    ["archived", "Archived Items"],
  ].forEach(([v, l]) => {
    const opt = createEl("option", "", l);
    opt.value = v;
    statusSelect.append(opt);
  });
  statusSelect.value = state.status;

  toolbar.append(searchInput, catSelect, statusSelect);
  const tableMount = createEl("div");

  const renderInvTable = () => {
    if (loading) {
      tableMount.replaceChildren(createEl("p", "hint", "Loading inventory records from Cloud Firestore..."));
      return;
    }
    if (!invCol?.ok) {
      tableMount.replaceChildren(
        createEl("div", "sm-chart-empty", invCol?.error?.message || "Unable to load inventory.")
      );
      return;
    }

    const filtered = filterInventoryItems(state.items, state);
    if (filtered.length === 0) {
      const emptyBox = createEl("div", "sm-chart-empty");
      emptyBox.append(
        createEl("strong", "", state.items.length === 0 ? "No Inventory Items in Firestore Yet" : "No Matching Inventory Items"),
        createEl(
          "span",
          "",
          state.items.length === 0
            ? "Add CafeOrbit ingredients and supplies using 'Add Inventory Item'."
            : "Adjust search, category, or stock status filters."
        )
      );
      tableMount.replaceChildren(emptyBox);
      return;
    }

    const wrapper = createEl("div", "table-wrapper");
    wrapper.tabIndex = 0;
    wrapper.setAttribute("role", "region");
    wrapper.setAttribute("aria-label", "Inventory Items Table");

    const table = createEl("table", "orbit-table");
    table.append(createEl("caption", "", `Inventory Items (${filtered.length})`));

    const thead = createEl("thead");
    const headRow = createEl("tr");
    ["SKU", "Item Name", "Category", "Supplier", "Current Stock", "Min Level", "Unit Price", "Stock Value", "Status", "Actions"].forEach((col) => {
      const th = createEl("th", "", col);
      th.scope = "col";
      headRow.append(th);
    });
    thead.append(headRow);

    const tbody = createEl("tbody");
    filtered.forEach((item) => {
      const tr = createEl("tr");
      const skuTh = createEl("th", "", item.sku);
      skuTh.scope = "row";

      const nameTd = createEl("td", "", item.name);
      nameTd.dataset.label = "Item Name";
      const catTd = createEl("td", "", item.category);
      catTd.dataset.label = "Category";

      const matchedSup = resolveSupplierForInventoryItem(item, state.suppliers);
      const supText = matchedSup
        ? `${matchedSup.name} (${matchedSup.phone || matchedSup.supplierId})`
        : item.supplierRef || "—";
      const supTd = createEl("td", "", supText);
      supTd.dataset.label = "Supplier";

      const qtyTd = createEl("td", "", `${item.currentQuantity} ${item.unit}`);
      qtyTd.dataset.label = "Current Stock";
      const minTd = createEl("td", "", `${item.minStockQuantity} ${item.unit}`);
      minTd.dataset.label = "Min Level";
      const priceTd = createEl("td", "", formatINR(item.purchasePrice));
      priceTd.dataset.label = "Unit Price";
      const valTd = createEl("td", "", formatINR(item.stockValue));
      valTd.dataset.label = "Stock Value";

      const statusTd = createEl("td");
      statusTd.dataset.label = "Status";
      statusTd.append(
        createEl(
          "span",
          `badge ${item.isArchived ? "badge-neutral" : item.status.badgeClass}`,
          item.isArchived ? "Archived" : item.status.label
        )
      );

      const actionsTd = createEl("td");
      actionsTd.dataset.label = "Actions";
      const actionWrap = createEl("div", "sm-emp-actions");

      if (!item.isArchived) {
        const inBtn = createEl("button", "btn btn-primary btn-sm", "Stock In");
        inBtn.type = "button";
        inBtn.addEventListener("click", () => openStockMovementDialog(item, "stock_in"));

        const outBtn = createEl("button", "btn btn-secondary btn-sm", "Stock Out");
        outBtn.type = "button";
        outBtn.disabled = item.currentQuantity <= 0;
        outBtn.addEventListener("click", () => openStockMovementDialog(item, "stock_out"));

        const editBtn = createEl("button", "btn btn-secondary btn-sm", "Edit");
        editBtn.type = "button";
        editBtn.addEventListener("click", () => openInventoryItemDialog(item, state));

        actionWrap.append(inBtn, outBtn, editBtn);
      }

      const archiveBtn = createEl(
        "button",
        "btn btn-ghost btn-sm",
        item.isArchived ? "Restore" : "Archive"
      );
      archiveBtn.type = "button";
      archiveBtn.addEventListener("click", () => openArchiveConfirmDialog(item, state));
      actionWrap.append(archiveBtn);

      actionsTd.append(actionWrap);
      tr.append(skuTh, nameTd, catTd, supTd, qtyTd, minTd, priceTd, valTd, statusTd, actionsTd);
      tbody.append(tr);
    });

    table.append(thead, tbody);
    wrapper.append(table);
    tableMount.replaceChildren(wrapper);
  };

  searchInput.addEventListener("input", () => {
    state.search = searchInput.value;
    renderInvTable();
  });
  catSelect.addEventListener("change", () => {
    state.category = catSelect.value;
    renderInvTable();
  });
  statusSelect.addEventListener("change", () => {
    state.status = statusSelect.value;
    renderInvTable();
  });

  renderInvTable();
  dirCard.append(dirHeader, toolbar, tableMount);

  // 4. Inventory History Table Card
  const historyCard = createEl("article", "card");
  historyCard.style.display = "grid";
  historyCard.style.gap = "var(--space-3)";
  const historyHeader = createEl("div", "card-header");
  historyHeader.style.marginBlockEnd = "0";
  historyHeader.append(
    createEl("h3", "", "Inventory Transaction History"),
    createEl("span", "badge badge-neutral", "Firestore: inventoryTransactions")
  );
  historyCard.append(historyHeader);

  if (loading) {
    historyCard.append(createEl("p", "hint", "Loading transaction history from Cloud Firestore..."));
  } else if (!txCol?.ok) {
    historyCard.append(
      createEl("div", "sm-chart-empty", txCol?.error?.message || "Unable to load inventory transactions.")
    );
  } else if (state.transactions.length === 0) {
    const emptyTx = createEl("div", "sm-chart-empty");
    emptyTx.append(
      createEl("strong", "", "No Stock Transactions Recorded Yet"),
      createEl("span", "", "Every Stock In or Stock Out action automatically records an immutable audit entry here.")
    );
    historyCard.append(emptyTx);
  } else {
    const wrapper = createEl("div", "table-wrapper");
    wrapper.tabIndex = 0;
    wrapper.setAttribute("role", "region");
    wrapper.setAttribute("aria-label", "Inventory Transaction History");

    const table = createEl("table", "orbit-table");
    table.append(createEl("caption", "", `Recent Transactions (${state.transactions.length})`));

    const thead = createEl("thead");
    const headRow = createEl("tr");
    ["Item Name", "Transaction Type", "Quantity Changed", "Previous Qty", "New Qty", "Reason / Reference", "Recorded By", "Date & Time"].forEach((col) => {
      const th = createEl("th", "", col);
      th.scope = "col";
      headRow.append(th);
    });
    thead.append(headRow);

    const tbody = createEl("tbody");
    state.transactions.forEach((tx) => {
      const tr = createEl("tr");
      const isIn = tx.type === "stock_in";
      const unit = tx.unit || "";

      const nameTh = createEl("th", "", tx.itemName || tx.itemId || "—");
      nameTh.scope = "row";

      const typeTd = createEl("td");
      typeTd.dataset.label = "Transaction Type";
      typeTd.append(
        createEl("span", `badge ${isIn ? "badge-success" : "badge-warning"}`, isIn ? "Stock In" : "Stock Out")
      );

      const deltaTd = createEl(
        "td",
        "",
        `${isIn ? "+" : "−"}${tx.quantityChanged ?? 0} ${unit}`.trim()
      );
      deltaTd.dataset.label = "Quantity Changed";

      const prevTd = createEl("td", "", `${tx.previousQuantity ?? 0} ${unit}`.trim());
      prevTd.dataset.label = "Previous Qty";

      const newTd = createEl("td", "", `${tx.newQuantity ?? 0} ${unit}`.trim());
      newTd.dataset.label = "New Qty";

      const reasonTd = createEl("td", "", tx.reason || "—");
      reasonTd.dataset.label = "Reason / Reference";

      const byTd = createEl("td", "", tx.recordedBy || "Super Master");
      byTd.dataset.label = "Recorded By";

      const timeTd = createEl("td", "", formatDateTime(tx.createdAt));
      timeTd.dataset.label = "Date & Time";

      tr.append(nameTh, typeTd, deltaTd, prevTd, newTd, reasonTd, byTd, timeTd);
      tbody.append(tr);
    });

    table.append(thead, tbody);
    wrapper.append(table);
    historyCard.append(wrapper);
  }

  container.replaceChildren(headerCard, alertsCard, dirCard, historyCard);
}

function openInventoryItemDialog(existingItem, state) {
  const dialog = document.getElementById("sm-inventory-item-dialog");
  const form = document.getElementById("sm-inv-item-form");
  const banner = document.getElementById("sm-inv-dialog-banner");
  const titleEl = document.getElementById("sm-inv-dialog-title");
  const qtyInput = document.getElementById("inv-form-qty");
  const qtyHint = document.getElementById("inv-form-qty-hint");
  const catList = document.getElementById("inv-category-suggestions");
  const supList = document.getElementById("inv-supplier-suggestions");
  if (!dialog || !form) return;

  form.reset();
  showBanner(banner, "", "");

  if (catList) {
    catList.replaceChildren(...INVENTORY_CATEGORIES.map((c) => createEl("option", "", c)));
  }
  if (supList) {
    supList.replaceChildren(
      ...state.suppliers
        .map(normalizeSupplierRecord)
        .filter((s) => s.isActive)
        .map((s) => createEl("option", "", `${s.supplierId} — ${s.name}`))
    );
  }

  const isEdit = Boolean(existingItem);
  if (titleEl) titleEl.textContent = isEdit ? "Edit Inventory Item" : "Add Inventory Item";
  document.getElementById("inv-form-current-id").value = isEdit ? existingItem.itemId : "";

  if (isEdit) {
    document.getElementById("inv-form-name").value = existingItem.name || "";
    document.getElementById("inv-form-sku").value = existingItem.sku || "";
    document.getElementById("inv-form-category").value = existingItem.category || "";
    document.getElementById("inv-form-unit").value = existingItem.unit || "pieces";
    qtyInput.value = existingItem.currentQuantity ?? 0;
    qtyInput.readOnly = true;
    if (qtyHint) qtyHint.textContent = "Read-only here: use Stock In or Stock Out so every stock change creates an audit record.";
    document.getElementById("inv-form-min").value = existingItem.minStockQuantity ?? 0;
    document.getElementById("inv-form-price").value = existingItem.purchasePrice ?? 0;
    document.getElementById("inv-form-expiry").value = existingItem.expiryDate || "";
    document.getElementById("inv-form-supplier").value = existingItem.supplierRef || "";
  } else {
    qtyInput.readOnly = false;
    if (qtyHint) qtyHint.textContent = "Opening balance on creation; subsequent stock changes use Stock In / Stock Out.";
  }

  dialog.showModal();
}

function openStockMovementDialog(item, type) {
  const dialog = document.getElementById("sm-inventory-stock-dialog");
  const form = document.getElementById("sm-inv-stock-form");
  const banner = document.getElementById("sm-inv-stock-banner");
  const titleEl = document.getElementById("sm-inv-stock-title");
  const costGroup = document.getElementById("inv-stock-cost-group");
  const reasonLabel = document.getElementById("inv-stock-reason-label");
  const reasonInput = document.getElementById("inv-stock-reason");
  if (!dialog || !form) return;

  form.reset();
  showBanner(banner, "", "");
  dialog._activeItem = item;

  const isOut = type === "stock_out";
  if (titleEl) titleEl.textContent = isOut ? `Stock Out · ${item.name}` : `Stock In · ${item.name}`;
  document.getElementById("inv-stock-item-id").value = item.itemId;
  document.getElementById("inv-stock-type").value = type;
  document.getElementById("inv-stock-item-meta").textContent = `${item.name} (${item.sku})`;
  document.getElementById("inv-stock-current-display").textContent = `${item.currentQuantity} ${item.unit}`;
  document.getElementById("inv-stock-projected").textContent = `${item.currentQuantity} ${item.unit}`;

  if (costGroup) costGroup.hidden = isOut;
  if (reasonLabel) reasonLabel.textContent = isOut ? "Reason for Stock Out (Required)" : "Supplier / Invoice Reference (Optional)";
  if (reasonInput) reasonInput.required = isOut;

  dialog.showModal();
}

function openArchiveConfirmDialog(item, state) {
  const dialog = document.getElementById("sm-inventory-archive-dialog");
  const titleEl = document.getElementById("sm-inv-archive-title");
  const msgEl = document.getElementById("sm-inv-archive-message");
  const btn = document.getElementById("sm-inv-archive-confirm-btn");
  if (!dialog || !btn) return;

  const nextArchived = !item.isArchived;
  if (titleEl) titleEl.textContent = nextArchived ? "Archive Inventory Item" : "Restore Inventory Item";
  if (msgEl) {
    msgEl.textContent = nextArchived
      ? `Archive "${item.name}" (${item.sku})? Archived items are excluded from active stock alerts and valuation while keeping transaction history intact.`
      : `Restore "${item.name}" (${item.sku}) back to active inventory?`;
  }
  btn.textContent = nextArchived ? "Archive Item" : "Restore Item";

  const freshBtn = btn.cloneNode(true);
  btn.replaceWith(freshBtn);
  freshBtn.addEventListener("click", async () => {
    freshBtn.disabled = true;
    try {
      await archiveInventoryItemRecord(item.itemId, nextArchived);
      dialog.close();
      showToast({
        title: nextArchived ? "Item Archived" : "Item Restored",
        message: item.name,
        variant: "success",
      });
      await state.onRefresh?.(false);
    } catch (err) {
      showToast({
        title: "Action Failed",
        message: err?.message || "Unable to update archive state.",
        variant: "error",
      });
    } finally {
      freshBtn.disabled = false;
    }
  });

  dialog.showModal();
}

function bindInventoryDialogsOnce(sharedState) {
  const itemDialog = document.getElementById("sm-inventory-item-dialog");
  if (!itemDialog || itemDialog.dataset.bound === "true") return;
  itemDialog.dataset.bound = "true";

  document.querySelectorAll("[data-close-inv-dialog]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById(btn.dataset.closeInvDialog)?.close();
    });
  });

  const itemForm = document.getElementById("sm-inv-item-form");
  const itemBanner = document.getElementById("sm-inv-dialog-banner");
  const itemSubmit = document.getElementById("sm-inv-item-submit");

  if (itemForm) {
    attachFieldValidators(itemForm);
    itemForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (itemSubmit?.disabled) return;
      if (!validateFormAndFocus(itemForm)) {
        showBanner(itemBanner, "error", "Please complete all required inventory fields accurately.");
        return;
      }

      const currentId = itemForm.currentId.value || null;
      const mode = currentId ? "edit" : "create";
      const draft = {
        name: itemForm.name.value,
        sku: itemForm.sku.value,
        category: itemForm.category.value,
        unit: itemForm.unit.value,
        currentQuantity: itemForm.currentQuantity.value,
        minStockQuantity: itemForm.minStockQuantity.value,
        purchasePrice: itemForm.purchasePrice.value,
        supplierRef: itemForm.supplierRef.value,
        expiryDate: itemForm.expiryDate.value,
      };

      if (itemSubmit) itemSubmit.disabled = true;
      try {
        await saveInventoryItemRecord(draft, {
          existingItems: sharedState.items,
          mode,
          currentId,
        });
        itemDialog.close();
        showToast({
          title: mode === "edit" ? "Inventory Updated" : "Inventory Item Added",
          message: `${draft.name} (${draft.sku.toUpperCase()}) saved to Cloud Firestore.`,
          variant: "success",
        });
        await sharedState.onRefresh?.(false);
      } catch (err) {
        showBanner(itemBanner, "error", err?.message || "Unable to save inventory item.");
      } finally {
        if (itemSubmit) itemSubmit.disabled = false;
      }
    });
  }

  const stockDialog = document.getElementById("sm-inventory-stock-dialog");
  const stockForm = document.getElementById("sm-inv-stock-form");
  const stockBanner = document.getElementById("sm-inv-stock-banner");
  const stockSubmit = document.getElementById("sm-inv-stock-submit");
  const stockQtyInput = document.getElementById("inv-stock-qty");
  const projectedEl = document.getElementById("inv-stock-projected");

  const updateProjection = () => {
    const item = stockDialog?._activeItem;
    if (!item || !projectedEl || !stockForm) return;
    const check = validateStockMovementDraft(item, {
      type: stockForm.type.value,
      quantity: stockQtyInput.value,
      reason: stockForm.reason.value,
      purchaseCost: stockForm.purchaseCost.value,
    });
    if (check.errors.quantity) {
      projectedEl.textContent = check.errors.quantity;
    } else {
      projectedEl.textContent = `${check.preview.previousQuantity} → ${check.preview.newQuantity} ${item.unit}`;
    }
  };

  stockQtyInput?.addEventListener("input", updateProjection);

  if (stockForm && stockDialog) {
    attachFieldValidators(stockForm);
    stockForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (stockSubmit?.disabled) return;
      if (!validateFormAndFocus(stockForm)) {
        showBanner(stockBanner, "error", "Please enter a valid quantity and required reason.");
        return;
      }

      const itemId = stockForm.itemId.value;
      const input = {
        type: stockForm.type.value,
        quantity: stockForm.quantity.value,
        purchaseCost: stockForm.purchaseCost.value,
        reason: stockForm.reason.value,
      };

      if (stockSubmit) stockSubmit.disabled = true;
      try {
        const tx = await recordStockMovement(itemId, input);
        stockDialog.close();
        showToast({
          title: input.type === "stock_in" ? "Stock In Recorded" : "Stock Out Recorded",
          message: `${tx.itemName}: ${tx.previousQuantity} → ${tx.newQuantity} ${tx.unit}`,
          variant: "success",
        });
        await sharedState.onRefresh?.(false);
      } catch (err) {
        showBanner(stockBanner, "error", err?.message || "Unable to record stock transaction.");
      } finally {
        if (stockSubmit) stockSubmit.disabled = false;
      }
    });
  }
}
