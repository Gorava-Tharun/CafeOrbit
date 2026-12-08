import {
  SUGGESTED_CATEGORIES,
  checkCategoryDeletionSafety,
  effectiveItemPrice,
  filterAndSortCategories,
  filterAndSortMenuItems,
  isSafeImageUrl,
  normalizeCatalogItem,
} from "../utils/menu-validation.js";
import { formatINR } from "../utils/super-master-analytics.js";
import { createPaginationBar, paginateList } from "../utils/dom-helpers.js";
import { attachFieldValidators, validateFormAndFocus } from "../utils/validation.js";
import {
  archiveMenuItemRecord,
  deleteCategoryRecord,
  deleteMenuItemRecord,
  saveCategoryRecord,
  saveMenuItemRecord,
  toggleCategoryActiveStatus,
  toggleMenuItemAvailability,
} from "../services/menu-service.js";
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

function buildDietBadge(foodType) {
  const short =
    foodType === "Non-Vegetarian" ? "Non-Veg" : foodType === "Egg" ? "Egg" : "Veg";
  const cls =
    foodType === "Non-Vegetarian"
      ? "diet-nonveg"
      : foodType === "Egg"
        ? "diet-egg"
        : "diet-veg";
  const badge = createEl("span", `diet-badge ${cls}`);
  const dot = createEl("span", "diet-dot");
  dot.setAttribute("aria-hidden", "true");
  badge.append(dot, createEl("span", "", short));
  return badge;
}

/**
 * Shared confirmation modal helper for Delete and Archive operations.
 */
function openConfirmDialog({ title, message, confirmLabel = "Confirm", disableConfirm = false, onConfirm }) {
  const dialog = document.getElementById("sm-menu-confirm-dialog");
  const titleEl = document.getElementById("sm-menu-confirm-title");
  const msgEl = document.getElementById("sm-menu-confirm-message");
  const btn = document.getElementById("sm-menu-confirm-btn");
  if (!dialog || !btn) return;

  if (titleEl) titleEl.textContent = title;
  if (msgEl) msgEl.textContent = message;
  btn.textContent = confirmLabel;

  const freshBtn = btn.cloneNode(true);
  btn.replaceWith(freshBtn);
  freshBtn.hidden = Boolean(disableConfirm);
  freshBtn.disabled = Boolean(disableConfirm);
  if (!disableConfirm) {
    freshBtn.addEventListener("click", async () => {
      freshBtn.disabled = true;
      try {
        await onConfirm();
        dialog.close();
      } finally {
        freshBtn.disabled = false;
      }
    });
  }

  dialog.showModal();
}

function getSharedMenuState(container, { snapshot, onRefresh, onOpenCategories }) {
  const host = document.getElementById("dashboard-shell") || container;
  const state = host._smMenuState || {
    search: "",
    categoryId: "all",
    availability: "all",
    sort: "name-asc",
    page: 1,
    catSearch: "",
    catSort: "order-asc",
    categories: [],
    items: [],
    onRefresh: null,
    onOpenCategories: null,
  };
  const catsCol = snapshot?.collections?.categories;
  const menuCol = snapshot?.collections?.menu;
  state.categories = catsCol?.ok ? catsCol.items : [];
  state.items = menuCol?.ok ? menuCol.items : [];
  state.onRefresh = onRefresh;
  state.onOpenCategories = onOpenCategories;
  host._smMenuState = state;
  bindMenuDialogsOnce(state);
  return state;
}

/**
 * Renders the Super Master Menu Management dashboard module (`#sm-view-menu`).
 */
export function renderMenuManagementModule(
  container,
  { snapshot, loading, onRefresh, onOpenCategories }
) {
  if (!container) return;
  const state = getSharedMenuState(container, { snapshot, onRefresh, onOpenCategories });
  const menuCol = snapshot?.collections?.menu;
  const catsCol = snapshot?.collections?.categories;
  const catMap = new Map(state.categories.map((c) => [c.id || c.categoryId, c]));
  const items = state.items.map((raw) => {
    const cat = catMap.get(raw.categoryId);
    return normalizeCatalogItem({
      ...raw,
      categoryName: cat?.name || raw.categoryName || "Uncategorized",
    });
  });

  const availableCount = items.filter((i) => i.isAvailable && !i.isArchived).length;
  const unavailableCount = items.filter((i) => !i.isAvailable || i.isArchived).length;
  const featuredCount = items.filter((i) => i.isFeatured || i.isBestseller).length;

  const card = createEl("article", "card");
  card.style.display = "grid";
  card.style.gap = "var(--space-4)";

  const header = createEl("div", "card-header");
  header.style.marginBlockEnd = "0";
  const titleWrap = createEl("div");
  titleWrap.append(
    createEl("h2", "", "Menu Management"),
    createEl("p", "hint", "Manage CafeOrbit dishes, pricing, categories, and availability synced with the customer homepage.")
  );
  const actions = createEl("div", "sm-emp-actions");
  const catsBtn = createEl("button", "btn btn-secondary btn-sm", "Manage Categories");
  catsBtn.type = "button";
  catsBtn.addEventListener("click", () => state.onOpenCategories?.());

  const refreshBtn = createEl("button", "btn btn-secondary btn-sm", "Refresh");
  refreshBtn.type = "button";
  refreshBtn.addEventListener("click", () => state.onRefresh?.(true));

  const addBtn = createEl("button", "btn btn-primary btn-sm", "Add Menu Item");
  addBtn.type = "button";
  addBtn.id = "sm-open-add-menu-btn";
  addBtn.addEventListener("click", () => openMenuItemDialog(null, state));

  actions.append(catsBtn, refreshBtn, addBtn);
  header.append(titleWrap, actions);

  const facts = createEl("div", "sm-module-facts");
  [
    ["Total Menu Items", loading ? "..." : menuCol?.ok ? String(items.length) : "Unavailable"],
    ["Available", loading ? "..." : menuCol?.ok ? String(availableCount) : "Unavailable"],
    ["Unavailable / Archived", loading ? "..." : menuCol?.ok ? String(unavailableCount) : "Unavailable"],
    ["Featured / Bestsellers", loading ? "..." : menuCol?.ok ? String(featuredCount) : "Unavailable"],
  ].forEach(([label, val]) => {
    const box = createEl("div", "sm-module-fact");
    box.append(createEl("span", "", label), createEl("strong", "", val));
    facts.append(box);
  });

  // Toolbar: Search, Category filter, Availability filter, Sort
  const toolbar = createEl("div", "sm-menu-toolbar");
  const searchInput = createEl("input", "input-control");
  searchInput.type = "search";
  searchInput.id = "sm-menu-search";
  searchInput.placeholder = "Search menu item, category, or description...";
  searchInput.setAttribute("aria-label", "Search menu items");
  searchInput.value = state.search;

  const catSelect = createEl("select", "select-control");
  catSelect.id = "sm-menu-category-filter";
  catSelect.setAttribute("aria-label", "Filter menu by category");
  const allCatOpt = createEl("option", "", "All Categories");
  allCatOpt.value = "all";
  catSelect.append(allCatOpt);
  state.categories.forEach((cat) => {
    const opt = createEl("option", "", cat.name);
    opt.value = cat.id || cat.categoryId;
    catSelect.append(opt);
  });
  catSelect.value = state.categoryId;

  const availSelect = createEl("select", "select-control");
  availSelect.id = "sm-menu-availability-filter";
  availSelect.setAttribute("aria-label", "Filter menu by availability");
  [
    ["all", "All Statuses"],
    ["available", "Available Only"],
    ["unavailable", "Unavailable Only"],
    ["archived", "Archived"],
  ].forEach(([v, l]) => {
    const opt = createEl("option", "", l);
    opt.value = v;
    availSelect.append(opt);
  });
  availSelect.value = state.availability;

  const sortSelect = createEl("select", "select-control");
  sortSelect.id = "sm-menu-sort";
  sortSelect.setAttribute("aria-label", "Sort menu items");
  [
    ["name-asc", "Name: A to Z"],
    ["name-desc", "Name: Z to A"],
    ["price-asc", "Price: Low to High"],
    ["price-desc", "Price: High to Low"],
  ].forEach(([v, l]) => {
    const opt = createEl("option", "", l);
    opt.value = v;
    sortSelect.append(opt);
  });
  sortSelect.value = state.sort;

  toolbar.append(searchInput, catSelect, availSelect, sortSelect);

  const gridMount = createEl("div");
  const renderCards = () => {
    if (loading) {
      gridMount.replaceChildren(createEl("p", "hint", "Loading menu items from Cloud Firestore..."));
      return;
    }

    if (!menuCol?.ok) {
      const errBox = createEl("div", "sm-chart-empty");
      errBox.append(
        createEl("strong", "", "Unable to Load Menu Collection"),
        createEl("span", "", menuCol?.error?.message || "Firestore read permission required.")
      );
      gridMount.replaceChildren(errBox);
      return;
    }

    const filtered = filterAndSortMenuItems(state.items, {
      search: state.search,
      categoryId: state.categoryId,
      availability: state.availability,
      sort: state.sort,
    });

    if (filtered.length === 0) {
      const emptyBox = createEl("div", "sm-chart-empty");
      emptyBox.append(
        createEl("strong", "", items.length === 0 ? "No Menu Items in Firestore Yet" : "No Matching Menu Items"),
        createEl(
          "span",
          "",
          items.length === 0
            ? catsCol?.ok && state.categories.length === 0
              ? "Start by adding categories under Categories, then create your first CafeOrbit menu item."
              : "Click 'Add Menu Item' to publish your first dish to Cloud Firestore."
            : "Adjust search, category, or availability filters."
        )
      );
      gridMount.replaceChildren(emptyBox);
      return;
    }

    const { pageItems, currentPage } = paginateList(filtered, state.page || 1, 12);
    state.page = currentPage;

    const grid = createEl("div", "sm-menu-cards-grid");
    pageItems.forEach((raw) => {
      const item = normalizeCatalogItem(raw);
      const itemCard = createEl("article", `food-card${item.isAvailable ? "" : " is-unavailable"}`);

      const media = createEl("div", "food-card-media");
      const img = document.createElement("img");
      img.src = item.imageURL;
      img.alt = item.name;
      img.width = 800;
      img.height = 600;
      img.loading = "lazy";
      const topBadge = createEl(
        "span",
        `badge ${item.isArchived ? "badge-neutral" : item.isAvailable ? "badge-gold" : "badge-error"} food-card-badge`,
        item.isArchived ? "Archived" : item.badge
      );
      media.append(img, topBadge);

      const body = createEl("div", "food-card-body");
      const metaRow = createEl("div", "food-card-meta-row");
      metaRow.append(createEl("span", "badge badge-neutral", item.categoryName), buildDietBadge(item.foodType));

      const titleRow = createEl("div", "food-card-title-row");
      titleRow.append(createEl("h3", "food-card-title", item.name));

      const priceWrap = createEl("div", "sm-price-stack");
      const finalPrice = effectiveItemPrice(item);
      priceWrap.append(createEl("span", "food-price", formatINR(finalPrice)));
      if (item.discountPrice && item.discountPrice < item.regularPrice) {
        priceWrap.append(createEl("span", "sm-price-strike", formatINR(item.regularPrice)));
      }
      titleRow.append(priceWrap);

      const desc = createEl("p", "food-card-desc", item.description);

      const statusRow = createEl("div", "food-card-status-row");
      statusRow.append(
        createEl(
          "span",
          `badge ${item.isArchived ? "badge-neutral" : item.isAvailable ? "badge-success" : "badge-error"}`,
          item.isArchived ? "Archived" : item.isAvailable ? "Available" : "Unavailable"
        ),
        createEl("span", "food-prep-time", item.prepTime)
      );

      const cardActions = createEl("div", "sm-menu-card-actions");

      const toggleBtn = createEl(
        "button",
        "btn btn-secondary btn-sm",
        item.isAvailable ? "Set Unavailable" : "Set Available"
      );
      toggleBtn.type = "button";
      toggleBtn.disabled = item.isArchived;
      toggleBtn.addEventListener("click", async () => {
        toggleBtn.disabled = true;
        try {
          await toggleMenuItemAvailability(item.itemId, !item.isAvailable);
          showToast({
            title: "Availability Updated",
            message: `${item.name} is now ${!item.isAvailable ? "Available" : "Unavailable"}.`,
            variant: "success",
          });
          await state.onRefresh?.(false);
        } catch (err) {
          showToast({
            title: "Update Failed",
            message: err?.message || "Unable to update availability.",
            variant: "error",
          });
        } finally {
          toggleBtn.disabled = item.isArchived;
        }
      });

      const editBtn = createEl("button", "btn btn-secondary btn-sm", "Edit");
      editBtn.type = "button";
      editBtn.addEventListener("click", () => openMenuItemDialog(raw, state));

      const archiveBtn = createEl(
        "button",
        "btn btn-ghost btn-sm",
        item.isArchived ? "Restore" : "Archive"
      );
      archiveBtn.type = "button";
      archiveBtn.addEventListener("click", () => {
        openConfirmDialog({
          title: item.isArchived ? "Restore Menu Item" : "Archive Menu Item",
          message: item.isArchived
            ? `Restore "${item.name}" from archive so it can be managed again?`
            : `Archive "${item.name}"? Archived items are hidden from customer ordering while keeping historical records intact.`,
          confirmLabel: item.isArchived ? "Restore Item" : "Archive Item",
          onConfirm: async () => {
            try {
              await archiveMenuItemRecord(item.itemId, !item.isArchived);
              showToast({
                title: item.isArchived ? "Item Restored" : "Item Archived",
                message: item.name,
                variant: "success",
              });
              await state.onRefresh?.(false);
            } catch (err) {
              showToast({
                title: "Action Failed",
                message: err?.message || "Unable to update archive status.",
                variant: "error",
              });
            }
          },
        });
      });

      const deleteBtn = createEl("button", "btn btn-ghost btn-sm", "Delete");
      deleteBtn.type = "button";
      deleteBtn.style.color = "var(--color-error)";
      deleteBtn.addEventListener("click", () => {
        openConfirmDialog({
          title: "Delete Menu Item",
          message: `Permanently delete "${item.name}" from Cloud Firestore? This cannot be undone.`,
          confirmLabel: "Delete Permanently",
          onConfirm: async () => {
            try {
              await deleteMenuItemRecord(item.itemId);
              showToast({
                title: "Menu Item Deleted",
                message: item.name,
                variant: "info",
              });
              await state.onRefresh?.(false);
            } catch (err) {
              showToast({
                title: "Delete Failed",
                message: err?.message || "Unable to delete menu item.",
                variant: "error",
              });
            }
          },
        });
      });

      cardActions.append(toggleBtn, editBtn, archiveBtn, deleteBtn);
      body.append(metaRow, titleRow, desc, statusRow, cardActions);
      itemCard.append(media, body);
      grid.append(itemCard);
    });

    const pager = createPaginationBar({
      totalItems: filtered.length,
      currentPage,
      pageSize: 12,
      onPageChange: (next) => {
        state.page = next;
        renderCards();
      },
    });
    gridMount.replaceChildren(grid, pager);
  };

  searchInput.addEventListener("input", () => {
    state.search = searchInput.value;
    state.page = 1;
    renderCards();
  });
  catSelect.addEventListener("change", () => {
    state.categoryId = catSelect.value;
    state.page = 1;
    renderCards();
  });
  availSelect.addEventListener("change", () => {
    state.availability = availSelect.value;
    state.page = 1;
    renderCards();
  });
  sortSelect.addEventListener("change", () => {
    state.sort = sortSelect.value;
    state.page = 1;
    renderCards();
  });

  renderCards();
  card.append(header, facts, toolbar, gridMount);
  container.replaceChildren(card);
}

/**
 * Renders the Super Master Categories management module (`#sm-view-categories`).
 */
export function renderCategoryManagementModule(container, { snapshot, loading, onRefresh }) {
  if (!container) return;
  const state = getSharedMenuState(container, { snapshot, onRefresh });
  const catsCol = snapshot?.collections?.categories;
  const categories = state.categories;
  const items = state.items;

  const card = createEl("article", "card");
  card.style.display = "grid";
  card.style.gap = "var(--space-4)";

  const header = createEl("div", "card-header");
  header.style.marginBlockEnd = "0";
  const titleWrap = createEl("div");
  titleWrap.append(
    createEl("h2", "", "Menu Categories"),
    createEl("p", "hint", "Manage real category documents stored in Cloud Firestore (`categories`).")
  );
  const actions = createEl("div", "sm-emp-actions");
  const refreshBtn = createEl("button", "btn btn-secondary btn-sm", "Refresh");
  refreshBtn.type = "button";
  refreshBtn.addEventListener("click", () => state.onRefresh?.(true));

  const addBtn = createEl("button", "btn btn-primary btn-sm", "Add Category");
  addBtn.type = "button";
  addBtn.id = "sm-open-add-category-btn";
  addBtn.addEventListener("click", () => openCategoryDialog(null));

  actions.append(refreshBtn, addBtn);
  header.append(titleWrap, actions);

  const facts = createEl("div", "sm-module-facts");
  [
    ["Total Categories", loading ? "..." : catsCol?.ok ? String(categories.length) : "Unavailable"],
    ["Active Categories", loading ? "..." : catsCol?.ok ? String(categories.filter((c) => c.isActive !== false).length) : "Unavailable"],
    ["Assigned Menu Items", loading ? "..." : snapshot?.collections?.menu?.ok ? String(items.length) : "Unavailable"],
  ].forEach(([label, val]) => {
    const box = createEl("div", "sm-module-fact");
    box.append(createEl("span", "", label), createEl("strong", "", val));
    facts.append(box);
  });

  // Suggested standard categories (clicking opens modal pre-filled; never auto-seeds)
  const existingNames = new Set(categories.map((c) => String(c.name || "").trim().toLowerCase()));
  const missingSuggestions = SUGGESTED_CATEGORIES.filter((name) => !existingNames.has(name.toLowerCase()));
  let suggestionsBlock = null;
  if (missingSuggestions.length > 0 && catsCol?.ok) {
    suggestionsBlock = createEl("div", "sm-preset-pills");
    suggestionsBlock.append(createEl("span", "hint", "Quick-create suggested categories:"));
    missingSuggestions.forEach((name) => {
      const chip = createEl("button", "filter-pill", `+ ${name}`);
      chip.type = "button";
      chip.addEventListener("click", () => openCategoryDialog({ name }));
      suggestionsBlock.append(chip);
    });
  }

  // Toolbar: Search and Sort Categories
  const catToolbar = createEl("div", "sm-emp-toolbar");
  catToolbar.style.gridTemplateColumns = "minmax(0, 1.6fr) minmax(170px, 0.8fr)";
  const catSearchInput = createEl("input", "input-control");
  catSearchInput.type = "search";
  catSearchInput.id = "sm-cat-search";
  catSearchInput.placeholder = "Search categories by name or description...";
  catSearchInput.setAttribute("aria-label", "Search categories");
  catSearchInput.value = state.catSearch;

  const catSortSelect = createEl("select", "select-control");
  catSortSelect.id = "sm-cat-sort";
  catSortSelect.setAttribute("aria-label", "Sort categories");
  [
    ["order-asc", "Display Order (Low to High)"],
    ["name-asc", "Name: A to Z"],
    ["name-desc", "Name: Z to A"],
    ["items-desc", "Most Menu Items"],
  ].forEach(([val, label]) => {
    const opt = createEl("option", "", label);
    opt.value = val;
    catSortSelect.append(opt);
  });
  catSortSelect.value = state.catSort;
  catToolbar.append(catSearchInput, catSortSelect);

  const gridMount = createEl("div");
  const renderCatGrid = () => {
    if (loading) {
      gridMount.replaceChildren(createEl("p", "hint", "Loading categories from Cloud Firestore..."));
      return;
    }
    if (!catsCol?.ok) {
      const errBox = createEl("div", "sm-chart-empty");
      errBox.append(
        createEl("strong", "", "Unable to Load Categories"),
        createEl("span", "", catsCol?.error?.message || "Firestore read permission required.")
      );
      gridMount.replaceChildren(errBox);
      return;
    }

    const filteredCats = filterAndSortCategories(categories, items, {
      search: state.catSearch,
      sort: state.catSort,
    });

    if (filteredCats.length === 0) {
      const emptyBox = createEl("div", "sm-chart-empty");
      emptyBox.append(
        createEl("strong", "", categories.length === 0 ? "No Categories in Firestore Yet" : "No Matching Categories"),
        createEl(
          "span",
          "",
          categories.length === 0
            ? "Create categories manually with 'Add Category' or pick any suggested category above."
            : "Adjust your category search query."
        )
      );
      gridMount.replaceChildren(emptyBox);
      return;
    }

    const grid = createEl("div", "sm-menu-cards-grid");
    filteredCats.forEach((cat) => {
      const catId = cat.categoryId;
      const catCard = createEl("article", `category-photo-card${cat.isActive ? "" : " is-unavailable"}`);

      const media = createEl("div", "category-photo-media");
      const img = document.createElement("img");
      img.src = cat.imageURL;
      img.alt = cat.name || "Category image";
      img.width = 800;
      img.height = 600;
      img.loading = "lazy";
      media.append(img);

      const body = createEl("div", "category-photo-body");
      const top = createEl("div", "category-photo-top");
      top.append(
        createEl("h3", "", cat.name),
        createEl("span", "badge badge-neutral", `${cat.itemCount} item${cat.itemCount === 1 ? "" : "s"}`)
      );

      const statusRow = createEl("div", "food-card-status-row");
      statusRow.append(
        createEl("span", cat.isActive ? "badge badge-success" : "badge badge-neutral", cat.isActive ? "Active" : "Inactive"),
        createEl("span", "food-prep-time", `Order #${cat.displayOrder}`)
      );

      const desc = createEl("p", "", cat.description || "CafeOrbit menu collection");

      const btnRow = createEl("div", "sm-menu-card-actions");

      const toggleBtn = createEl(
        "button",
        "btn btn-secondary btn-sm",
        cat.isActive ? "Deactivate" : "Activate"
      );
      toggleBtn.type = "button";
      toggleBtn.addEventListener("click", async () => {
        toggleBtn.disabled = true;
        try {
          await toggleCategoryActiveStatus(catId, !cat.isActive);
          showToast({
            title: cat.isActive ? "Category Deactivated" : "Category Activated",
            message: `${cat.name} is now ${!cat.isActive ? "Active" : "Inactive"}.`,
            variant: "success",
          });
          await state.onRefresh?.(false);
        } catch (err) {
          showToast({
            title: "Update Failed",
            message: err?.message || "Unable to update category status.",
            variant: "error",
          });
        } finally {
          toggleBtn.disabled = false;
        }
      });

      const editBtn = createEl("button", "btn btn-secondary btn-sm", "Edit");
      editBtn.type = "button";
      editBtn.addEventListener("click", () => openCategoryDialog(cat, true));

      const delBtn = createEl("button", "btn btn-ghost btn-sm", "Delete");
      delBtn.type = "button";
      delBtn.style.color = "var(--color-error)";
      delBtn.addEventListener("click", () => {
        const safety = checkCategoryDeletionSafety(catId, state.items);
        if (!safety.safe) {
          openConfirmDialog({
            title: "Category Still In Use",
            message: `Warning: "${cat.name}" is referenced by ${safety.referencedCount} menu item(s) (${safety.referencingNames.join(", ")}). Reassign or delete those menu items before deleting this category.`,
            disableConfirm: true,
          });
          return;
        }
        openConfirmDialog({
          title: "Delete Category",
          message: `Permanently delete category "${cat.name}" from Cloud Firestore? This category currently has 0 menu items.`,
          confirmLabel: "Delete Category",
          onConfirm: async () => {
            try {
              await deleteCategoryRecord(catId, state.items);
              showToast({
                title: "Category Deleted",
                message: cat.name,
                variant: "info",
              });
              await state.onRefresh?.(false);
            } catch (err) {
              showToast({
                title: "Cannot Delete Category",
                message: err?.message || "Unable to delete category.",
                variant: "error",
              });
            }
          },
        });
      });

      btnRow.append(toggleBtn, editBtn, delBtn);
      body.append(top, statusRow, desc, btnRow);
      catCard.append(media, body);
      grid.append(catCard);
    });
    gridMount.replaceChildren(grid);
  };

  catSearchInput.addEventListener("input", () => {
    state.catSearch = catSearchInput.value;
    renderCatGrid();
  });
  catSortSelect.addEventListener("change", () => {
    state.catSort = catSortSelect.value;
    renderCatGrid();
  });

  renderCatGrid();
  card.append(header, facts);
  if (suggestionsBlock) card.append(suggestionsBlock);
  card.append(catToolbar, gridMount);
  container.replaceChildren(card);
}

function openMenuItemDialog(existingRaw, state) {
  const dialog = document.getElementById("sm-menu-item-dialog");
  const form = document.getElementById("sm-menu-item-form");
  const banner = document.getElementById("sm-menu-dialog-banner");
  const titleEl = document.getElementById("sm-menu-dialog-title");
  const catSelect = document.getElementById("menu-form-category");
  const previewImg = document.getElementById("menu-form-preview-img");
  if (!dialog || !form || !catSelect) return;

  form.reset();
  showBanner(banner, "", "");

  const defaultOpt = createEl("option", "", "Select category...");
  defaultOpt.value = "";
  catSelect.replaceChildren(
    defaultOpt,
    ...state.categories.map((cat) => {
      const opt = createEl("option", "", cat.name);
      opt.value = cat.id || cat.categoryId;
      return opt;
    })
  );

  if (state.categories.length === 0) {
    showBanner(
      banner,
      "warning",
      "No categories exist in Firestore yet. Create a category in the Categories section before adding items."
    );
  }

  const isEdit = Boolean(existingRaw);
  if (titleEl) titleEl.textContent = isEdit ? "Edit Menu Item" : "Add Menu Item";
  document.getElementById("menu-item-id-hidden").value = isEdit ? existingRaw.itemId || existingRaw.id : "";

  if (isEdit) {
    document.getElementById("menu-form-name").value = existingRaw.name || "";
    catSelect.value = existingRaw.categoryId || "";
    document.getElementById("menu-form-desc").value = existingRaw.description || "";
    document.getElementById("menu-form-price").value = existingRaw.price ?? "";
    document.getElementById("menu-form-discount").value = existingRaw.discountPrice ?? "";
    document.getElementById("menu-form-foodtype").value = existingRaw.foodType || "Vegetarian";
    document.getElementById("menu-form-prep").value = existingRaw.preparationTime ?? 5;
    document.getElementById("menu-form-image-url").value = existingRaw.imageURL || "";
    document.getElementById("menu-form-available").checked = existingRaw.isAvailable !== false;
    document.getElementById("menu-form-featured").checked = Boolean(existingRaw.isFeatured);
    document.getElementById("menu-form-bestseller").checked = Boolean(existingRaw.isBestseller);
    if (previewImg) {
      previewImg.src = isSafeImageUrl(existingRaw.imageURL)
        ? existingRaw.imageURL
        : "assets/images/food-cortado.jpg";
    }
  } else {
    document.getElementById("menu-form-image-url").value = "assets/images/food-cortado.jpg";
    if (previewImg) previewImg.src = "assets/images/food-cortado.jpg";
  }

  dialog.showModal();
}

function openCategoryDialog(cat = null, isEdit = false) {
  const dialog = document.getElementById("sm-category-dialog");
  const form = document.getElementById("sm-category-form");
  const banner = document.getElementById("sm-cat-dialog-banner");
  const titleEl = document.getElementById("sm-cat-dialog-title");
  const previewImg = document.getElementById("cat-form-preview-img");
  if (!dialog || !form) return;

  form.reset();
  showBanner(banner, "", "");
  if (titleEl) titleEl.textContent = isEdit ? "Edit Category" : "Add Category";
  document.getElementById("cat-form-id-hidden").value = isEdit ? cat?.id || cat?.categoryId || "" : "";
  document.getElementById("cat-form-name").value = cat?.name || "";
  document.getElementById("cat-form-desc").value = cat?.description ?? cat?.tagline ?? "";
  document.getElementById("cat-form-order").value = cat?.displayOrder ?? 1;
  document.getElementById("cat-form-active").value = cat?.isActive === false ? "inactive" : "active";
  const safeImg = isSafeImageUrl(cat?.imageURL) ? cat.imageURL : "assets/images/food-cortado.jpg";
  document.getElementById("cat-form-image-url").value = safeImg;
  if (previewImg) previewImg.src = safeImg;
  dialog.showModal();
}

function bindMenuDialogsOnce(sharedState) {
  const itemDialog = document.getElementById("sm-menu-item-dialog");
  if (!itemDialog || itemDialog.dataset.bound === "true") return;
  itemDialog.dataset.bound = "true";

  let activeObjectUrl = null;
  const clearObjectUrl = () => {
    if (activeObjectUrl) {
      URL.revokeObjectURL(activeObjectUrl);
      activeObjectUrl = null;
    }
  };

  document.querySelectorAll("[data-close-menu-dialog]").forEach((btn) => {
    btn.addEventListener("click", () => {
      clearObjectUrl();
      document.getElementById(btn.dataset.closeMenuDialog)?.close();
    });
  });

  const fileInput = document.getElementById("menu-form-image-file");
  const urlInput = document.getElementById("menu-form-image-url");
  const previewImg = document.getElementById("menu-form-preview-img");

  fileInput?.addEventListener("change", () => {
    clearObjectUrl();
    const file = fileInput.files?.[0];
    if (file && previewImg) {
      activeObjectUrl = URL.createObjectURL(file);
      previewImg.src = activeObjectUrl;
    }
  });

  urlInput?.addEventListener("input", () => {
    if (!fileInput?.files?.length && previewImg && isSafeImageUrl(urlInput.value)) {
      previewImg.src = urlInput.value.trim();
    }
  });

  const itemForm = document.getElementById("sm-menu-item-form");
  const itemBanner = document.getElementById("sm-menu-dialog-banner");
  const itemSubmit = document.getElementById("sm-menu-item-submit");

  if (itemForm) {
    attachFieldValidators(itemForm);
    itemForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (itemSubmit?.disabled) return;
      if (!validateFormAndFocus(itemForm)) {
        showBanner(itemBanner, "error", "Please complete all required menu item fields.");
        return;
      }

      const currentId = itemForm.currentId.value || null;
      const mode = currentId ? "edit" : "create";
      const draft = {
        name: itemForm.name.value,
        categoryId: itemForm.categoryId.value,
        description: itemForm.description.value,
        price: itemForm.price.value,
        discountPrice: itemForm.discountPrice.value,
        foodType: itemForm.foodType.value,
        preparationTime: itemForm.preparationTime.value,
        imageURL: itemForm.imageURL.value,
        imageFile: fileInput?.files?.[0] || null,
        isAvailable: itemForm.isAvailable.checked,
        isFeatured: itemForm.isFeatured.checked,
        isBestseller: itemForm.isBestseller.checked,
      };

      if (itemSubmit) itemSubmit.disabled = true;
      try {
        await saveMenuItemRecord(draft, {
          categories: sharedState.categories,
          existingItems: sharedState.items,
          mode,
          currentId,
        });
        clearObjectUrl();
        itemDialog.close();
        showToast({
          title: mode === "edit" ? "Menu Item Updated" : "Menu Item Created",
          message: `${draft.name} saved to Cloud Firestore.`,
          variant: "success",
        });
        await sharedState.onRefresh?.(false);
      } catch (err) {
        showBanner(itemBanner, "error", err?.message || "Unable to save menu item.");
      } finally {
        if (itemSubmit) itemSubmit.disabled = false;
      }
    });
  }

  const catDialog = document.getElementById("sm-category-dialog");
  const catForm = document.getElementById("sm-category-form");
  const catBanner = document.getElementById("sm-cat-dialog-banner");
  const catSubmit = document.getElementById("sm-cat-submit");
  const catFileInput = document.getElementById("cat-form-image-file");
  const catUrlInput = document.getElementById("cat-form-image-url");
  const catPreviewImg = document.getElementById("cat-form-preview-img");

  catFileInput?.addEventListener("change", () => {
    clearObjectUrl();
    const file = catFileInput.files?.[0];
    if (file && catPreviewImg) {
      activeObjectUrl = URL.createObjectURL(file);
      catPreviewImg.src = activeObjectUrl;
    }
  });

  catUrlInput?.addEventListener("input", () => {
    if (!catFileInput?.files?.length && catPreviewImg && isSafeImageUrl(catUrlInput.value)) {
      catPreviewImg.src = catUrlInput.value.trim();
    }
  });

  if (catForm && catDialog) {
    attachFieldValidators(catForm);
    catForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (catSubmit?.disabled) return;
      if (!validateFormAndFocus(catForm)) {
        showBanner(catBanner, "error", "Enter a valid category name and display order.");
        return;
      }

      const currentId = catForm.currentId.value || null;
      const mode = currentId ? "edit" : "create";
      const draft = {
        name: catForm.name.value,
        description: catForm.description.value,
        displayOrder: catForm.displayOrder.value,
        isActive: catForm.isActive.value === "active",
        imageURL: catForm.imageURL.value,
        imageFile: catFileInput?.files?.[0] || null,
      };

      if (catSubmit) catSubmit.disabled = true;
      try {
        await saveCategoryRecord(draft, {
          existingCategories: sharedState.categories,
          mode,
          currentId,
        });
        clearObjectUrl();
        catDialog.close();
        showToast({
          title: mode === "edit" ? "Category Updated" : "Category Created",
          message: `${draft.name} saved to Cloud Firestore.`,
          variant: "success",
        });
        await sharedState.onRefresh?.(false);
      } catch (err) {
        showBanner(catBanner, "error", err?.message || "Unable to save category.");
      } finally {
        if (catSubmit) catSubmit.disabled = false;
      }
    });
  }
}
