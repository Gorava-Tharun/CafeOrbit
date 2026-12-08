import { SPECIAL_OFFERS } from "../data/menu-data.js";
import { subscribeToPublicCatalog } from "../services/menu-service.js";
import { describeFirestoreError } from "../services/super-master-service.js";
import {
  effectiveItemPrice,
  filterAndSortMenuItems,
  isSafeImageUrl,
} from "../utils/menu-validation.js";
import { formatINR } from "../utils/super-master-analytics.js";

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
 * Builds a customer menu card strictly from live Firestore item records.
 */
function buildFoodCard(item, { onViewDetails, onAddToCart }) {
  const card = createElement("article", `food-card${item.available ? "" : " is-unavailable"}`);

  const media = createElement("div", "food-card-media");
  const img = document.createElement("img");
  img.src = item.image;
  img.alt = item.alt;
  img.width = 1200;
  img.height = 896;
  img.loading = "lazy";
  img.decoding = "async";

  const topBadge = createElement(
    "span",
    `badge ${item.available ? "badge-gold" : "badge-error"} food-card-badge`,
    item.badge
  );
  media.append(img, topBadge);

  const body = createElement("div", "food-card-body");

  const metaRow = createElement("div", "food-card-meta-row");
  const catTag = createElement("span", "badge badge-neutral", item.category);
  const dietBadge = buildDietBadge(item.type);
  metaRow.append(catTag, dietBadge);

  const titleRow = createElement("div", "food-card-title-row");
  const title = createElement("h3", "food-card-title", item.name);

  const priceWrap = createElement("div", "sm-price-stack");
  const activePrice = effectiveItemPrice(item);
  priceWrap.append(createElement("span", "food-price", formatINR(activePrice)));
  if (item.discountPrice && item.discountPrice < item.regularPrice) {
    priceWrap.append(createElement("span", "sm-price-strike", formatINR(item.regularPrice)));
  }
  titleRow.append(title, priceWrap);

  const desc = createElement("p", "food-card-desc", item.shortDesc);

  const statusRow = createElement("div", "food-card-status-row");
  statusRow.append(buildAvailabilityBadge(item.available), createElement("span", "food-prep-time", item.prepTime));

  const actions = createElement("div", "food-card-actions");

  const detailsBtn = createElement("button", "btn btn-secondary btn-sm", "View Details");
  detailsBtn.type = "button";
  detailsBtn.setAttribute("aria-label", `View details for ${item.name}`);
  detailsBtn.addEventListener("click", () => onViewDetails(item));

  const addBtn = createElement(
    "button",
    "btn btn-primary btn-sm",
    item.available ? "Add to Cart" : "Unavailable"
  );
  addBtn.type = "button";
  if (!item.available) {
    addBtn.disabled = true;
  } else {
    addBtn.setAttribute("aria-label", `Add ${item.name} to cart`);
    addBtn.addEventListener("click", () => onAddToCart(item.id));
  }

  actions.append(detailsBtn, addBtn);
  body.append(metaRow, titleRow, desc, statusRow, actions);
  card.append(media, body);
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

  const handleAddToCart = (itemId) => {
    cart?.addItem(itemId);
  };

  if (offersGrid) {
    const offerCards = SPECIAL_OFFERS.map((offer) => {
      const card = createElement("article", "offer-card");
      const badge = createElement("span", "badge badge-gold", offer.badge);
      const title = createElement("h3", "", offer.title);
      const desc = createElement("p", "", offer.description);
      const footer = createElement("div", "offer-card-footer");
      const tag = createElement("strong", "offer-highlight", offer.highlight);
      const cta = createElement("a", "btn btn-secondary btn-sm", "Browse Menu");
      cta.href = "#menu";
      footer.append(tag, cta);
      card.append(badge, title, desc, footer);
      return card;
    });
    offersGrid.replaceChildren(...offerCards);
  }

  const syncCategoryPills = () => {
    categoryPillsEl?.querySelectorAll("[data-category-filter]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.categoryFilter === state.category));
    });
  };

  const selectCategoryAndScroll = (categoryId) => {
    state.category = categoryId;
    syncCategoryPills();
    renderMenu();
    document.getElementById("menu")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const renderCategorySection = () => {
    if (categoryGrid) {
      if (state.categories.length === 0) {
        const msg = state.loading
          ? "Loading cafe categories from Cloud Firestore..."
          : state.error
            ? "Categories unavailable until Cloud Firestore read rules are published."
            : "No menu categories published in Cloud Firestore yet.";
        categoryGrid.replaceChildren(createElement("p", "hint", msg));
      } else {
        const countByCategory = Object.groupBy(state.availableItems, (item) => item.categoryId);
        const categoryCards = state.categories.map((cat) => {
          const catId = cat.id || cat.categoryId;
          const card = createElement("article", "category-photo-card");
          const media = createElement("div", "category-photo-media");
          const img = document.createElement("img");
          img.src = isSafeImageUrl(cat.imageURL) ? cat.imageURL : "assets/images/food-cortado.jpg";
          img.alt = cat.name || "Category";
          img.width = 1200;
          img.height = 896;
          img.loading = "lazy";
          img.decoding = "async";
          media.append(img);

          const body = createElement("div", "category-photo-body");
          const top = createElement("div", "category-photo-top");
          const itemCount = (countByCategory[catId] ?? []).length;
          top.append(
            createElement("h3", "", cat.name || catId),
            createElement("span", "badge badge-neutral", `${itemCount} Items`)
          );

          const desc = createElement("p", "", cat.description || cat.tagline || "Freshly crafted cafe selection.");
          const viewBtn = createElement("button", "btn btn-secondary btn-sm category-view-btn", "View Items");
          viewBtn.type = "button";
          viewBtn.setAttribute("aria-label", `View items in ${cat.name || catId}`);
          viewBtn.addEventListener("click", () => selectCategoryAndScroll(catId));

          body.append(top, desc, viewBtn);
          card.append(media, body);
          return card;
        });
        categoryGrid.replaceChildren(...categoryCards);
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

  const renderHighlights = () => {
    if (featuredGrid) {
      const featured = state.availableItems.filter((item) => item.isFeatured);
      featuredGrid.replaceChildren(
        ...(featured.length
          ? featured.map((item) =>
              buildFoodCard(item, { onViewDetails: openDetailsModal, onAddToCart: handleAddToCart })
            )
          : [createElement("p", "hint", state.loading ? "Loading featured items..." : "No featured menu items published yet.")])
      );
    }

    if (popularGrid) {
      const popular = state.availableItems.filter((item) => item.isBestseller).slice(0, 4);
      popularGrid.replaceChildren(
        ...(popular.length
          ? popular.map((item) =>
              buildFoodCard(item, { onViewDetails: openDetailsModal, onAddToCart: handleAddToCart })
            )
          : [createElement("p", "hint", state.loading ? "Loading popular items..." : "No bestseller menu items published yet.")])
      );
    }
  };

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
      if (emptyStateEl) emptyStateEl.hidden = false;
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
        `Unable to load live Cloud Firestore menu: ${describeFirestoreError(err)}`
      );
      renderCategorySection();
      renderHighlights();
      renderMenu();
    },
  });
}
