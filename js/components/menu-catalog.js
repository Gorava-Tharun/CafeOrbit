import { subscribeToPublicCatalog } from "../services/menu-service.js";
import {
  effectiveItemPrice,
  filterAndSortMenuItems,
  isSafeImageUrl,
} from "../utils/menu-validation.js";
import { formatINR } from "../utils/super-master-analytics.js";

/**
 * Formats Firestore read errors for public/customer menu browsing without
 * misreporting public read failures as missing admin custom claims.
 */
export function describePublicMenuError(err) {
  const code = err?.code || "";
  if (code === "permission-denied") {
    return "Missing or insufficient Firestore permissions. Customer menu browsing requires published public read Security Rules (firestore.rules) on project cafeorbit-2ea2d.";
  }
  if (code === "unavailable") {
    return "Cloud Firestore is currently unavailable or offline. Check your connection and try again.";
  }
  if (code === "firebase/not-configured") {
    return "Firebase project configuration is missing.";
  }
  return err?.message || "Unable to load live menu from Cloud Firestore.";
}

function createElement(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

function buildDietBadge(type) {
  const cls =
    type === "Non-Veg" ? "diet-nonveg" : type === "Egg" ? "diet-egg" : "diet-veg";
  const badge = createElement("span", `diet-badge ${cls}`);
  const dot = createElement("span", "diet-dot");
  dot.setAttribute("aria-hidden", "true");
  const label = createElement("span", "", type);
  badge.append(dot, label);
  return badge;
}

function buildAvailabilityBadge(available) {
  return createElement(
    "span",
    `badge ${available ? "badge-success" : "badge-error"}`,
    available ? "Available" : "Unavailable"
  );
}

/**
 * Builds a clean white customer food card with circular cropped image,
 * Veg/Non-Veg/Egg mark, availability status, ₹ pricing, and green '+' button.
 */
function buildFoodCard(item, { onViewDetails, onAddToCart }) {
  const card = createElement("article", `orbit-food-card${item.available ? "" : " is-unavailable"}`);

  const topRow = createElement("div", "orbit-food-card-top");
  topRow.append(buildDietBadge(item.type), buildAvailabilityBadge(item.available));

  const mediaWrap = createElement("div", "orbit-food-circle-wrap");
  const circleBtn = document.createElement("button");
  circleBtn.type = "button";
  circleBtn.className = "orbit-food-circle";
  circleBtn.setAttribute("aria-label", `View details for ${item.name}`);
  const img = document.createElement("img");
  img.src = item.image;
  img.alt = item.alt;
  img.width = 240;
  img.height = 240;
  img.loading = "lazy";
  img.decoding = "async";
  circleBtn.append(img);
  circleBtn.addEventListener("click", () => onViewDetails(item));
  mediaWrap.append(circleBtn);

  const body = createElement("div", "orbit-food-body");
  const title = createElement("h3", "orbit-food-name", item.name);
  title.addEventListener("click", () => onViewDetails(item));
  const desc = createElement(
    "p",
    "orbit-food-desc",
    item.shortDesc || `${item.category} · ${item.prepTime}`
  );
  body.append(title, desc);

  const variants = Array.isArray(item.variants) ? item.variants : [];
  const footer = createElement("div", "orbit-food-footer");

  const priceWrap = createElement("div", "orbit-food-price-group");
  const activePrice = effectiveItemPrice(item, variants[0]?.label || "");
  priceWrap.append(createElement("span", "orbit-food-price", formatINR(activePrice)));
  if (item.discountPrice && item.discountPrice < item.regularPrice) {
    priceWrap.append(createElement("span", "sm-price-strike", formatINR(item.regularPrice)));
  }

  const actions = createElement("div", "orbit-food-actions");
  const detailsBtn = createElement(
    "button",
    "orbit-detail-btn",
    variants.length > 0 ? `${variants.length} sizes` : "Details"
  );
  detailsBtn.type = "button";
  detailsBtn.setAttribute("aria-label", `View details for ${item.name}`);
  detailsBtn.addEventListener("click", () => onViewDetails(item));

  const addBtn = createElement("button", "orbit-add-circle-btn", "+");
  addBtn.type = "button";
  addBtn.disabled = !item.available;
  addBtn.setAttribute(
    "aria-label",
    item.available ? `Add ${item.name} to order` : `${item.name} is unavailable`
  );
  if (item.available) {
    addBtn.addEventListener("click", () => onAddToCart(item));
  }

  actions.append(detailsBtn, addBtn);
  footer.append(priceWrap, actions);

  card.append(topRow, mediaWrap, body, footer);
  return card;
}

/**
 * Initializes the Customer Homepage Menu backed by live Cloud Firestore updates.
 * Automatically updates categories, menu cards, details modal, and temporary cart
 * when Super Master creates, edits, toggles availability, archives, or deletes items.
 * Never introduces fake menu items when Firestore is empty or restricted.
 */
export function initMenuCatalog(cart) {
  const categoryGrid = document.getElementById("category-cards-grid");
  const featuredGrid = document.getElementById("featured-food-grid");
  const popularGrid = document.getElementById("popular-food-grid");
  const offersGrid = document.getElementById("special-offers-grid");
  const menuGrid = document.getElementById("full-menu-grid");
  if (!menuGrid) return;

  const liveStatusEl = document.getElementById("menu-live-status");
  const searchInput = document.getElementById("menu-search");
  const categoryPillsEl = document.getElementById("menu-category-pills");
  const dietSelect = document.getElementById("menu-diet-filter");
  const sortSelect = document.getElementById("menu-sort-select");
  const resetBtn = document.getElementById("menu-reset-btn");
  const filterForm = document.getElementById("menu-filter-form");
  filterForm?.addEventListener("submit", (event) => event.preventDefault());
  const emptyResetBtn = document.getElementById("menu-empty-reset");
  const emptyStateEl = document.getElementById("menu-empty-state");
  const summaryEl = document.getElementById("menu-results-summary");

  const detailsDialog = document.getElementById("food-details-dialog");
  const detailImg = document.getElementById("detail-food-image");
  const detailTitle = document.getElementById("detail-food-title");
  const detailCategory = document.getElementById("detail-food-category");
  const detailType = document.getElementById("detail-food-type");
  const detailAvail = document.getElementById("detail-food-availability");
  const detailVariantsWrap = document.getElementById("detail-variants-wrap");
  const detailVariantSelect = document.getElementById("detail-variant-select");
  const detailPrice = document.getElementById("detail-food-price");
  const detailDesc = document.getElementById("detail-food-description");
  const detailAddBtn = document.getElementById("detail-add-cart-btn");

  let activeDetailItem = null;

  const state = {
    loading: true,
    error: null,
    categories: [],
    availableItems: [],
    query: "",
    category: "all",
    diet: "all",
    sort: "default",
  };

  const setLiveBanner = (variant, message) => {
    if (!liveStatusEl) return;
    if (!message) {
      liveStatusEl.hidden = true;
      delete liveStatusEl.dataset.state;
      liveStatusEl.textContent = "";
      return;
    }
    liveStatusEl.hidden = false;
    liveStatusEl.dataset.state = variant;
    liveStatusEl.textContent = message;
  };

  const openDetailsModal = (item) => {
    if (!detailsDialog) return;
    activeDetailItem = item;
    const variants = Array.isArray(item.variants) ? item.variants : [];
    const syncVariantPrice = () => {
      const selectedVar = variants.length > 0 ? detailVariantSelect?.value || "" : "";
      const priceVal = effectiveItemPrice(item, selectedVar);
      if (detailPrice) detailPrice.textContent = formatINR(priceVal);
      if (detailAddBtn) {
        detailAddBtn.disabled = !item.available;
        detailAddBtn.textContent = item.available
          ? `Add to Cart • ${formatINR(priceVal)}`
          : "Currently Unavailable";
      }
    };

    if (detailImg) {
      detailImg.src = item.image;
      detailImg.alt = item.alt;
    }
    if (detailTitle) detailTitle.textContent = item.name;
    if (detailCategory) detailCategory.textContent = item.category;
    if (detailType) detailType.replaceChildren(buildDietBadge(item.type));
    if (detailAvail) detailAvail.replaceChildren(buildAvailabilityBadge(item.available));
    if (detailDesc) detailDesc.textContent = item.fullDesc;

    if (detailVariantsWrap && detailVariantSelect) {
      if (variants.length > 0) {
        detailVariantsWrap.hidden = false;
        detailVariantSelect.replaceChildren(
          ...variants.map((v) => {
            const opt = createElement(
              "option",
              "",
              v.priceDelta > 0 ? `${v.label} (+${formatINR(v.priceDelta)})` : v.label
            );
            opt.value = v.label;
            return opt;
          })
        );
      } else {
        detailVariantsWrap.hidden = true;
        detailVariantSelect.replaceChildren();
      }
    }

    syncVariantPrice();
    detailsDialog.showModal();
  };

  detailVariantSelect?.addEventListener("change", () => {
    if (!activeDetailItem) return;
    const variants = Array.isArray(activeDetailItem.variants) ? activeDetailItem.variants : [];
    const selectedVar = variants.length > 0 ? detailVariantSelect.value || "" : "";
    const priceVal = effectiveItemPrice(activeDetailItem, selectedVar);
    if (detailPrice) detailPrice.textContent = formatINR(priceVal);
    if (detailAddBtn && activeDetailItem.available) {
      detailAddBtn.textContent = `Add to Cart • ${formatINR(priceVal)}`;
    }
  });

  detailAddBtn?.addEventListener("click", () => {
    if (activeDetailItem?.available) {
      const variants = Array.isArray(activeDetailItem.variants) ? activeDetailItem.variants : [];
      const selectedVar = variants.length > 0 ? detailVariantSelect?.value || "" : "";
      cart?.addItem(activeDetailItem.id, selectedVar);
      detailsDialog?.close();
    }
  });

  detailsDialog?.querySelectorAll("[data-close-details]").forEach((btn) => {
    btn.addEventListener("click", () => detailsDialog.close());
  });

  const handleAddToCart = (item) => {
    const firstVariant = Array.isArray(item?.variants) && item.variants.length > 0 ? item.variants[0].label : "";
    cart?.addItem(item.id, firstVariant);
  };

  const syncCategoryPills = () => {
    [categoryGrid, categoryPillsEl].forEach((container) => {
      container?.querySelectorAll("[data-category-filter]").forEach((btn) => {
        const active = btn.dataset.categoryFilter === state.category;
        btn.setAttribute("aria-pressed", String(active));
        btn.classList.toggle("is-active", active);
      });
    });
  };

  const selectCategoryAndScroll = (categoryId) => {
    state.category = categoryId;
    syncCategoryPills();
    renderMenu();
  };

  const renderCategorySection = () => {
    if (categoryGrid) {
      if (state.loading) {
        categoryGrid.replaceChildren(createElement("p", "hint", "Loading cafe categories from Cloud Firestore..."));
      } else if (state.error) {
        categoryGrid.replaceChildren(
          createElement("p", "hint", "Categories unavailable until Cloud Firestore public read rules are active.")
        );
      } else if (state.categories.length === 0) {
        categoryGrid.replaceChildren(createElement("p", "hint", "No menu categories published in Cloud Firestore yet."));
      } else {
        const countByCategory = Object.groupBy(state.availableItems, (item) => item.categoryId);
        const makeCategoryCircle = ({ id, name, imageSrc, count }) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "orbit-cat-pill-btn";
          btn.dataset.categoryFilter = id;
          const active = state.category === id;
          btn.classList.toggle("is-active", active);
          btn.setAttribute("aria-pressed", String(active));

          const avatar = createElement("span", "orbit-cat-avatar");
          const img = document.createElement("img");
          img.src = imageSrc;
          img.alt = name;
          img.width = 96;
          img.height = 96;
          img.loading = "lazy";
          img.decoding = "async";
          avatar.append(img);

          const label = createElement("span", "orbit-cat-label", name);
          const countEl = createElement("span", "orbit-cat-count", `${count}`);
          btn.append(avatar, label, countEl);
          btn.addEventListener("click", () => selectCategoryAndScroll(id));
          return btn;
        };

        const allBtn = makeCategoryCircle({
          id: "all",
          name: "All Items",
          imageSrc: "assets/images/menu-showcase.jpg",
          count: state.availableItems.length,
        });

        const catBtns = state.categories.map((cat) => {
          const catId = cat.id || cat.categoryId;
          return makeCategoryCircle({
            id: catId,
            name: cat.name || catId,
            imageSrc: isSafeImageUrl(cat.imageURL) ? cat.imageURL : "assets/images/food-cortado.jpg",
            count: (countByCategory[catId] ?? []).length,
          });
        });

        categoryGrid.replaceChildren(allBtn, ...catBtns);
      }
    }

    if (categoryPillsEl) {
      const options = [
        { id: "all", name: "All Items" },
        ...state.categories.map((c) => ({ id: c.id || c.categoryId, name: c.name || c.id })),
      ];
      categoryPillsEl.replaceChildren(
        ...options.map((opt) => {
          const btn = createElement("button", "filter-pill", opt.name);
          btn.type = "button";
          btn.dataset.categoryFilter = opt.id;
          btn.setAttribute("aria-pressed", String(state.category === opt.id));
          btn.addEventListener("click", () => {
            state.category = opt.id;
            syncCategoryPills();
            renderMenu();
          });
          return btn;
        })
      );
    }
  };

  const renderHighlights = () => {};

  const renderMenu = () => {
    if (state.loading) {
      if (summaryEl) summaryEl.textContent = "Loading live menu from Cloud Firestore...";
      menuGrid.replaceChildren();
      if (emptyStateEl) emptyStateEl.hidden = true;
      return;
    }

    if (state.error) {
      if (summaryEl) summaryEl.textContent = "Live Cloud Firestore menu unavailable";
      menuGrid.replaceChildren();
      if (emptyStateEl) emptyStateEl.hidden = true;
      return;
    }

    const filtered = filterAndSortMenuItems(state.availableItems, {
      search: state.query,
      categoryId: state.category,
      availability: "active-only",
      diet: state.diet,
      sort: state.sort === "default" ? "name-asc" : state.sort,
    });

    if (summaryEl) {
      summaryEl.textContent = `Showing ${filtered.length} of ${state.availableItems.length} available menu items`;
    }

    if (filtered.length === 0) {
      menuGrid.replaceChildren();
      if (emptyStateEl) emptyStateEl.hidden = false;
      return;
    }

    if (emptyStateEl) emptyStateEl.hidden = true;
    menuGrid.replaceChildren(
      ...filtered.map((item) =>
        buildFoodCard(item, { onViewDetails: openDetailsModal, onAddToCart: handleAddToCart })
      )
    );
  };

  const resetAllFilters = () => {
    state.query = "";
    state.category = "all";
    state.diet = "all";
    state.sort = "default";
    if (searchInput) searchInput.value = "";
    if (dietSelect) dietSelect.value = "all";
    if (sortSelect) sortSelect.value = "default";
    syncCategoryPills();
    renderMenu();
  };

  searchInput?.addEventListener("input", (event) => {
    state.query = event.target.value;
    renderMenu();
  });

  dietSelect?.addEventListener("change", (event) => {
    state.diet = event.target.value;
    renderMenu();
  });

  sortSelect?.addEventListener("change", (event) => {
    state.sort = event.target.value;
    renderMenu();
  });

  resetBtn?.addEventListener("click", resetAllFilters);
  emptyResetBtn?.addEventListener("click", resetAllFilters);

  // Initial loading state
  setLiveBanner("info", "Loading live CafeOrbit menu from Cloud Firestore...");
  renderCategorySection();
  renderHighlights();
  renderMenu();

  // Subscribe to real-time Firestore menu & category updates
  subscribeToPublicCatalog({
    onUpdate: ({ categories, items }) => {
      state.loading = false;
      state.error = null;
      state.categories = categories;
      if (
        state.category !== "all" &&
        !categories.some((c) => (c.id || c.categoryId) === state.category)
      ) {
        state.category = "all";
      }
      // Hide unavailable or archived dishes from normal customer ordering
      state.availableItems = items.filter((item) => item.isAvailable && !item.isArchived);

      cart?.setCatalogItems?.(state.availableItems);

      if (state.availableItems.length === 0) {
        setLiveBanner(
          "info",
          "Connected to Cloud Firestore. No available menu items are published yet — dishes added by the Super Master will appear here automatically."
        );
      } else {
        setLiveBanner("", "");
      }

      renderCategorySection();
      renderHighlights();
      renderMenu();
    },
    onError: (err) => {
      state.loading = false;
      state.error = err;
      state.categories = [];
      state.availableItems = [];
      cart?.setCatalogItems?.([]);

      setLiveBanner(
        "error",
        `Unable to load live Cloud Firestore menu: ${describePublicMenuError(err)}`
      );
      renderCategorySection();
      renderHighlights();
      renderMenu();
    },
  });
}

/**
 * Shared accessible tab controller for switching between "Browse & Order" and "Order History".
 */
export function initBrowseHistoryTabs({
  browseTabId = "tab-browse-btn",
  historyTabId = "tab-history-btn",
  browsePanelId = "tab-panel-browse",
  historyPanelId = "tab-panel-history",
  initialTab = "browse",
  onTabChange = null,
} = {}) {
  const browseTab = document.getElementById(browseTabId);
  const historyTab = document.getElementById(historyTabId);
  const browsePanel = document.getElementById(browsePanelId);
  const historyPanel = document.getElementById(historyPanelId);
  if (!browseTab || !historyTab || !browsePanel || !historyPanel) return null;

  const tabs = [browseTab, historyTab];
  const activate = (key, { focusTab = false } = {}) => {
    const isHistory = key === "history";
    browseTab.setAttribute("aria-selected", String(!isHistory));
    historyTab.setAttribute("aria-selected", String(isHistory));
    browseTab.toggleAttribute("focusgroupstart", !isHistory);
    historyTab.toggleAttribute("focusgroupstart", isHistory);
    browsePanel.hidden = isHistory;
    historyPanel.hidden = !isHistory;
    if (focusTab) {
      (isHistory ? historyTab : browseTab).focus();
    }
    onTabChange?.(isHistory ? "history" : "browse");
  };

  browseTab.addEventListener("click", () => activate("browse"));
  historyTab.addEventListener("click", () => activate("history"));

  tabs.forEach((tab, idx) => {
    tab.addEventListener("keydown", (event) => {
      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        const nextIdx = (idx + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
        activate(nextIdx === 1 ? "history" : "browse", { focusTab: true });
      }
    });
  });

  activate(initialTab);
  return { activate };
}
