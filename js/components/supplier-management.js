import {
  computeSupplierMetrics,
  computeSupplierRelations,
  filterSuppliers,
} from "../utils/supplier-validation.js";
import { normalizeInventoryItem } from "../utils/inventory-validation.js";
import { formatINR, toDateSafe } from "../utils/super-master-analytics.js";
import { attachFieldValidators, validateFormAndFocus } from "../utils/validation.js";
import {
  saveSupplierRecord,
  setSupplierActiveStatus,
} from "../services/supplier-service.js";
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
 * Renders the Step 11 Supplier Management System inside `#sm-view-suppliers`.
 */
export function renderSupplierManagementModule(container, { snapshot, loading, onRefresh }) {
  if (!container) return;

  const state = container._smSupState || {
    search: "",
    status: "all",
    suppliers: [],
    inventory: [],
    transactions: [],
    onRefresh,
  };
  const supCol = snapshot?.collections?.suppliers;
  const invCol = snapshot?.collections?.inventory;
  const txCol = snapshot?.collections?.inventoryTransactions;

  state.suppliers = supCol?.ok ? supCol.items : [];
  state.inventory = invCol?.ok ? invCol.items : [];
  state.transactions = txCol?.ok ? txCol.items : [];
  state.onRefresh = onRefresh;
  container._smSupState = state;

  bindSupplierDialogsOnce(state);

  const metrics = computeSupplierMetrics(state.suppliers, state.inventory, state.transactions);

  // 1. Header & 4 Real-Firestore KPI Cards
  const headerCard = createEl("article", "card");
  headerCard.style.display = "grid";
  headerCard.style.gap = "var(--space-4)";

  const header = createEl("div", "card-header");
  header.style.marginBlockEnd = "0";
  const headerInfo = createEl("div");
  headerInfo.append(
    createEl("h2", "", "Supplier Management"),
    createEl("p", "hint", "Manage verified vendors, supplied ingredient categories, linked inventory SKUs, and purchase history.")
  );
  const actions = createEl("div", "sm-emp-actions");
  const refreshBtn = createEl("button", "btn btn-secondary btn-sm", "Refresh");
  refreshBtn.type = "button";
  refreshBtn.addEventListener("click", () => state.onRefresh?.(true));

  const addBtn = createEl("button", "btn btn-primary btn-sm", "Add Supplier");
  addBtn.type = "button";
  addBtn.id = "sm-open-add-supplier-btn";
  addBtn.addEventListener("click", () => openSupplierFormDialog(null));

  actions.append(refreshBtn, addBtn);
  header.append(headerInfo, actions);

  const kpiGrid = createEl("div", "sm-kpi-grid");
  [
    ["Total Suppliers", loading ? "..." : supCol?.ok ? String(metrics.totalSuppliers) : "Unavailable", "Firestore: suppliers"],
    ["Active Suppliers", loading ? "..." : supCol?.ok ? String(metrics.activeSuppliers) : "Unavailable", "Available for procurement"],
    ["Inactive Suppliers", loading ? "..." : supCol?.ok ? String(metrics.inactiveSuppliers) : "Unavailable", "Deactivated vendors"],
    ["Purchase Records", loading ? "..." : supCol?.ok && txCol?.ok ? String(metrics.totalPurchaseRecords) : "Unavailable", "Linked Stock-In entries"],
  ].forEach(([label, val, note]) => {
    const card = createEl("article", "kpi-card sm-kpi-card");
    card.append(
      createEl("span", "kpi-label", label),
      loading ? createEl("span", "sm-skeleton-block") : createEl("strong", "kpi-value", val),
      createEl("span", "kpi-delta", note)
    );
    kpiGrid.append(card);
  });

  headerCard.append(header, kpiGrid);

  // 2. Directory Card (Search + Status Filter + Table)
  const dirCard = createEl("article", "card");
  dirCard.style.display = "grid";
  dirCard.style.gap = "var(--space-4)";

  const dirHeader = createEl("div", "card-header");
  dirHeader.style.marginBlockEnd = "0";
  dirHeader.append(
    createEl("h3", "", "Supplier Directory"),
    createEl("span", "badge badge-neutral", "Firestore: suppliers")
  );

  const toolbar = createEl("div", "sm-emp-toolbar");
  toolbar.style.gridTemplateColumns = "minmax(0, 1.6fr) minmax(170px, 0.8fr)";
  const searchInput = createEl("input", "input-control");
  searchInput.type = "search";
  searchInput.id = "sm-sup-search";
  searchInput.placeholder = "Search Supplier ID, name, contact person, phone, or category...";
  searchInput.setAttribute("aria-label", "Search suppliers");
  searchInput.value = state.search;

  const statusSelect = createEl("select", "select-control");
  statusSelect.id = "sm-sup-status-filter";
  statusSelect.setAttribute("aria-label", "Filter suppliers by status");
  [
    ["all", "All Suppliers"],
    ["active", "Active Only"],
    ["inactive", "Inactive Only"],
  ].forEach(([v, l]) => {
    const opt = createEl("option", "", l);
    opt.value = v;
    statusSelect.append(opt);
  });
  statusSelect.value = state.status;
  toolbar.append(searchInput, statusSelect);

  const tableMount = createEl("div");
  const renderTable = () => {
    if (loading) {
      tableMount.replaceChildren(createEl("p", "hint", "Loading suppliers from Cloud Firestore..."));
      return;
    }
    if (!supCol?.ok) {
      tableMount.replaceChildren(
        createEl("div", "sm-chart-empty", supCol?.error?.message || "Unable to load suppliers.")
      );
      return;
    }

    const filtered = filterSuppliers(state.suppliers, state);
    if (filtered.length === 0) {
      const emptyBox = createEl("div", "sm-chart-empty");
      emptyBox.append(
        createEl("strong", "", state.suppliers.length === 0 ? "No Suppliers in Firestore Yet" : "No Matching Suppliers"),
        createEl(
          "span",
          "",
          state.suppliers.length === 0
            ? "Add your coffee roasters, dairy vendors, and kitchen suppliers using 'Add Supplier'."
            : "Adjust your search query or status filter."
        )
      );
      tableMount.replaceChildren(emptyBox);
      return;
    }

    const wrapper = createEl("div", "table-wrapper");
    wrapper.tabIndex = 0;
    wrapper.setAttribute("role", "region");
    wrapper.setAttribute("aria-label", "Supplier Directory Table");

    const table = createEl("table", "orbit-table");
    table.append(createEl("caption", "", `Suppliers (${filtered.length} of ${state.suppliers.length})`));

    const thead = createEl("thead");
    const headRow = createEl("tr");
    ["Supplier ID", "Supplier Name", "Contact Person", "Phone", "Categories", "Inventory Links", "Status", "Actions"].forEach((col) => {
      const th = createEl("th", "", col);
      th.scope = "col";
      headRow.append(th);
    });
    thead.append(headRow);

    const tbody = createEl("tbody");
    filtered.forEach((sup) => {
      const rel = computeSupplierRelations(sup, state.inventory, state.transactions);
      const tr = createEl("tr");

      const idTh = createEl("th", "", sup.supplierId);
      idTh.scope = "row";

      const nameTd = createEl("td", "", sup.name);
      nameTd.dataset.label = "Supplier Name";

      const contactTd = createEl("td", "", sup.contactPerson || "—");
      contactTd.dataset.label = "Contact Person";

      const phoneTd = createEl("td", "", sup.phone || "—");
      phoneTd.dataset.label = "Phone";

      const catsTd = createEl("td", "", sup.categories.join(", ") || "—");
      catsTd.dataset.label = "Categories";

      const invTd = createEl("td", "", `${rel.relatedItems.length} item${rel.relatedItems.length === 1 ? "" : "s"}`);
      invTd.dataset.label = "Inventory Links";

      const statusTd = createEl("td");
      statusTd.dataset.label = "Status";
      statusTd.append(
        createEl("span", sup.isActive ? "badge badge-success" : "badge badge-neutral", sup.isActive ? "Active" : "Inactive")
      );

      const actionsTd = createEl("td");
      actionsTd.dataset.label = "Actions";
      const wrap = createEl("div", "sm-emp-actions");

      const viewBtn = createEl("button", "btn btn-ghost btn-sm", "View");
      viewBtn.type = "button";
      viewBtn.addEventListener("click", () => openSupplierDetailsDialog(sup, state));

      const editBtn = createEl("button", "btn btn-secondary btn-sm", "Edit");
      editBtn.type = "button";
      editBtn.addEventListener("click", () => openSupplierFormDialog(sup));

      const toggleBtn = createEl(
        "button",
        "btn btn-secondary btn-sm",
        sup.isActive ? "Deactivate" : "Activate"
      );
      toggleBtn.type = "button";
      toggleBtn.addEventListener("click", () => openSupplierStatusConfirm(sup, state));

      wrap.append(viewBtn, editBtn, toggleBtn);
      actionsTd.append(wrap);

      tr.append(idTh, nameTd, contactTd, phoneTd, catsTd, invTd, statusTd, actionsTd);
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

  renderTable();
  dirCard.append(dirHeader, toolbar, tableMount);
  container.replaceChildren(headerCard, dirCard);
}

function openSupplierFormDialog(existingSup) {
  const dialog = document.getElementById("sm-supplier-form-dialog");
  const form = document.getElementById("sm-sup-form");
  const banner = document.getElementById("sm-sup-dialog-banner");
  const titleEl = document.getElementById("sm-sup-dialog-title");
  if (!dialog || !form) return;

  form.reset();
  showBanner(banner, "", "");

  const isEdit = Boolean(existingSup);
  if (titleEl) titleEl.textContent = isEdit ? `Edit Supplier · ${existingSup.name}` : "Add Supplier";
  document.getElementById("sup-form-current-id").value = isEdit ? existingSup.id : "";

  if (isEdit) {
    document.getElementById("sup-form-id").value = existingSup.supplierId || "";
    document.getElementById("sup-form-name").value = existingSup.name || "";
    document.getElementById("sup-form-contact").value = existingSup.contactPerson || "";
    document.getElementById("sup-form-phone").value = existingSup.phone || "";
    document.getElementById("sup-form-email").value = existingSup.email || "";
    document.getElementById("sup-form-gst").value = existingSup.gstNumber || "";
    document.getElementById("sup-form-address").value = existingSup.address || "";
    document.getElementById("sup-form-categories").value = (existingSup.categories || []).join(", ");
    document.getElementById("sup-form-status").value = existingSup.isActive ? "active" : "inactive";
    document.getElementById("sup-form-notes").value = existingSup.notes || "";
  }

  dialog.showModal();
}

function openSupplierDetailsDialog(sup, state) {
  const dialog = document.getElementById("sm-supplier-details-dialog");
  const body = document.getElementById("sm-sup-details-body");
  if (!dialog || !body) return;

  const rel = computeSupplierRelations(sup, state.inventory, state.transactions);

  const summary = createEl("div", "card");
  summary.style.padding = "var(--space-4)";
  summary.style.display = "grid";
  summary.style.gap = "var(--space-2)";
  const top = createEl("div", "card-header");
  top.style.marginBlockEnd = "0";
  top.append(
    createEl("h3", "", `${sup.name} (${sup.supplierId})`),
    createEl("span", sup.isActive ? "badge badge-success" : "badge badge-neutral", sup.isActive ? "Active" : "Inactive")
  );
  summary.append(top);

  const grid = createEl("div", "sm-emp-profile-grid");
  [
    ["Contact Person", sup.contactPerson || "—"],
    ["Phone Number", sup.phone || "—"],
    ["Email Address", sup.email || "Not provided"],
    ["GST Number", sup.gstNumber || "Not provided"],
    ["Business Address", sup.address || "—"],
    ["Total Purchase Value", formatINR(rel.totalPurchaseValue)],
  ].forEach(([label, value]) => {
    const cell = createEl("div", "sm-module-fact");
    cell.append(createEl("span", "", label), createEl("strong", "", value));
    grid.append(cell);
  });

  const catsLine = createEl("p", "hint", `Supplied Categories: ${sup.categories.join(", ") || "None"}`);
  summary.append(grid, catsLine);
  if (sup.notes) {
    summary.append(createEl("p", "hint", `Notes: ${sup.notes}`));
  }

  // Related Inventory Items
  const invSection = createEl("div");
  invSection.style.display = "grid";
  invSection.style.gap = "var(--space-2)";
  invSection.append(createEl("h4", "", `Related Inventory Items (${rel.relatedItems.length})`));
  if (rel.relatedItems.length === 0) {
    invSection.append(createEl("p", "hint", "No inventory items reference this supplier yet. Assign its Supplier ID or Name in Inventory Management."));
  } else {
    const list = createEl("div", "notification-list");
    rel.relatedItems.map(normalizeInventoryItem).forEach((item) => {
      const row = createEl("div", "notification-item");
      row.append(
        createEl("strong", "", `${item.name} (${item.sku})`),
        createEl("span", "", `Stock: ${item.currentQuantity} ${item.unit} · Unit Price: ${formatINR(item.purchasePrice)}`)
      );
      list.append(row);
    });
    invSection.append(list);
  }

  // Purchase History (real Stock-In transactions)
  const purchaseSection = createEl("div");
  purchaseSection.style.display = "grid";
  purchaseSection.style.gap = "var(--space-2)";
  purchaseSection.append(createEl("h4", "", `Purchase History (${rel.purchaseRecords.length})`));
  if (rel.purchaseRecords.length === 0) {
    purchaseSection.append(
      createEl(
        "p",
        "hint",
        "No linked Stock-In purchase entries found yet. Dedicated Purchase Order invoicing is scheduled for a future step."
      )
    );
  } else {
    const list = createEl("div", "notification-list");
    rel.purchaseRecords.slice(0, 8).forEach((tx) => {
      const row = createEl("div", "notification-item");
      const costText = tx.purchaseCost ? ` · Cost ${formatINR(tx.purchaseCost)}` : "";
      row.append(
        createEl("strong", "", `${tx.itemName} (+${tx.quantityChanged} ${tx.unit || ""})${costText}`),
        createEl("span", "", `${tx.reason || "Stock received"} · ${formatDateTime(tx.createdAt)}`)
      );
      list.append(row);
    });
    purchaseSection.append(list);
  }

  const actions = createEl("div", "dialog-actions");
  const closeBtn = createEl("button", "btn btn-ghost btn-sm", "Close");
  closeBtn.type = "button";
  closeBtn.addEventListener("click", () => dialog.close());

  const editBtn = createEl("button", "btn btn-secondary btn-sm", "Edit Supplier");
  editBtn.type = "button";
  editBtn.addEventListener("click", () => {
    dialog.close();
    openSupplierFormDialog(sup);
  });

  const toggleBtn = createEl(
    "button",
    "btn btn-primary btn-sm",
    sup.isActive ? "Deactivate Supplier" : "Activate Supplier"
  );
  toggleBtn.type = "button";
  toggleBtn.addEventListener("click", () => {
    dialog.close();
    openSupplierStatusConfirm(sup, state);
  });

  actions.append(closeBtn, editBtn, toggleBtn);
  body.replaceChildren(summary, invSection, purchaseSection, actions);
  dialog.showModal();
}

function openSupplierStatusConfirm(sup, state) {
  const dialog = document.getElementById("sm-supplier-confirm-dialog");
  const titleEl = document.getElementById("sm-sup-confirm-title");
  const msgEl = document.getElementById("sm-sup-confirm-message");
  const btn = document.getElementById("sm-sup-confirm-btn");
  if (!dialog || !btn) return;

  const nextActive = !sup.isActive;
  if (titleEl) titleEl.textContent = nextActive ? "Activate Supplier" : "Deactivate Supplier";
  if (msgEl) {
    msgEl.textContent = nextActive
      ? `Activate "${sup.name}" (${sup.supplierId}) so it appears in active procurement lists?`
      : `Deactivate "${sup.name}" (${sup.supplierId})? Existing inventory links and historical records will be preserved.`;
  }
  btn.textContent = nextActive ? "Activate" : "Deactivate";

  const freshBtn = btn.cloneNode(true);
  btn.replaceWith(freshBtn);
  freshBtn.addEventListener("click", async () => {
    freshBtn.disabled = true;
    try {
      await setSupplierActiveStatus(sup.id, nextActive);
      dialog.close();
      showToast({
        title: nextActive ? "Supplier Activated" : "Supplier Deactivated",
        message: `${sup.name} updated in Cloud Firestore.`,
        variant: "success",
      });
      await state.onRefresh?.(false);
    } catch (err) {
      showToast({
        title: "Status Update Failed",
        message: err?.message || "Unable to update supplier status.",
        variant: "error",
      });
    } finally {
      freshBtn.disabled = false;
    }
  });

  dialog.showModal();
}

function bindSupplierDialogsOnce(sharedState) {
  const dialog = document.getElementById("sm-supplier-form-dialog");
  if (!dialog || dialog.dataset.bound === "true") return;
  dialog.dataset.bound = "true";

  document.querySelectorAll("[data-close-sup-dialog]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById(btn.dataset.closeSupDialog)?.close();
    });
  });

  const form = document.getElementById("sm-sup-form");
  const banner = document.getElementById("sm-sup-dialog-banner");
  const submitBtn = document.getElementById("sm-sup-submit");

  if (form) {
    attachFieldValidators(form);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (submitBtn?.disabled) return;
      if (!validateFormAndFocus(form)) {
        showBanner(banner, "error", "Please complete all required supplier fields.");
        return;
      }

      const currentId = form.currentId.value || null;
      const mode = currentId ? "edit" : "create";
      const draft = {
        supplierId: form.supplierId.value,
        name: form.name.value,
        contactPerson: form.contactPerson.value,
        phone: form.phone.value,
        email: form.email.value,
        gstNumber: form.gstNumber.value,
        address: form.address.value,
        categories: form.categories.value,
        isActive: form.isActive.value === "active",
        notes: form.notes.value,
      };

      if (submitBtn) submitBtn.disabled = true;
      try {
        await saveSupplierRecord(draft, {
          existingSuppliers: sharedState.suppliers,
          mode,
          currentId,
        });
        dialog.close();
        showToast({
          title: mode === "edit" ? "Supplier Updated" : "Supplier Added",
          message: `${draft.name} (${draft.supplierId.toUpperCase()}) saved to Cloud Firestore.`,
          variant: "success",
        });
        await sharedState.onRefresh?.(false);
      } catch (err) {
        showBanner(banner, "error", err?.message || "Unable to save supplier.");
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }
}
