import { formatINR } from "../utils/super-master-analytics.js";
import { effectiveItemPrice } from "../utils/menu-validation.js";
import { computeCartPricingBreakdown } from "../utils/billing-validation.js";
import {
  MAX_RULE_VERIFIED_ORDER_ITEMS,
  ORDER_CHECKOUT_BACKEND_URL,
  placeCustomerOrderFromCart,
} from "../services/order-service.js";
import { evaluateCustomerOrderingAvailability } from "../utils/cafe-settings-validation.js";
import { showToast } from "./toast.js";

const CART_STORAGE_KEY = "cafeorbit-temp-cart-v1";

/**
 * Customer Cart & My Order Panel Manager.
 * Synchronizes product availability, variant prices, and validated tax/discount
 * calculations from live Cloud Firestore `menu` and `cafeSettings`.
 */
export function createCartManager({ onOrderPlaced = null } = {}) {
  const itemById = new Map();
  let entries = loadRawStoredCart();
  let catalogSynced = false;
  let cafeSettings = null;
  let checkoutPricing = null;

  const panelEl = document.getElementById("my-order-panel");
  const backdropEl = document.getElementById("my-order-backdrop");
  const mobileBarEl = document.getElementById("mobile-cart-bar");
  const mobileSummaryEl = document.getElementById("mobile-cart-summary");
  const dialog = document.getElementById("cart-dialog");
  const listEl = document.getElementById("cart-items-list");
  const emptyEl = document.getElementById("cart-empty-state");
  const subtotalEl = document.getElementById("cart-subtotal-value");
  const discountRowEl = document.getElementById("cart-discount-row");
  const discountEl = document.getElementById("cart-discount-value");
  const taxLabelEl = document.getElementById("cart-tax-label");
  const taxEl = document.getElementById("cart-tax-value");
  const totalEl = document.getElementById("cart-total-value");
  const totalCountEl = document.getElementById("cart-total-items");
  const headerBadgeEl = document.getElementById("header-cart-count");
  const clearBtn = document.getElementById("cart-clear-btn");
  const placeOrderBtn = document.getElementById("cart-place-order-btn");
  const orderTypeSelect = document.getElementById("cart-order-type");
  const orderTypeBtns = document.querySelectorAll("[data-order-type-btn]");
  const tableWrap = document.getElementById("cart-table-wrap");
  const tableSelect = document.getElementById("cart-table-number");
  const orderNotesInput = document.getElementById("cart-order-notes");
  const checkoutBanner = document.getElementById("cart-checkout-banner");
  const noticeEl = document.getElementById("my-order-notice") || dialog?.querySelector(".cart-demo-notice");
  let activeSubmissionToken = null;
  let submittingOrder = false;

  const syncServiceControls = () => {
    const currentType = orderTypeSelect?.value || "Table Dine-In";
    if (tableWrap) {
      tableWrap.hidden = currentType !== "Table Dine-In";
    }
    orderTypeBtns.forEach((btn) => {
      const active = btn.dataset.orderTypeBtn === currentType;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
  };

  orderTypeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (orderTypeSelect && btn.dataset.orderTypeBtn) {
        orderTypeSelect.value = btn.dataset.orderTypeBtn;
        syncServiceControls();
      }
    });
  });
  orderTypeSelect?.addEventListener("change", syncServiceControls);
  syncServiceControls();

  const setCheckoutBanner = (variant, message) => {
    if (!checkoutBanner) return;
    if (!message) {
      checkoutBanner.hidden = true;
      delete checkoutBanner.dataset.state;
      checkoutBanner.textContent = "";
      return;
    }
    checkoutBanner.hidden = false;
    checkoutBanner.dataset.state = variant;
    checkoutBanner.textContent = message;
  };

  const persist = () => {
    try {
      sessionStorage.setItem(CART_STORAGE_KEY, JSON.stringify(entries));
    } catch {
      // Safe fallback when storage is disabled
    }
  };

  const getTotals = () => {
    const activePricing = checkoutPricing || cafeSettings || {};
    const breakdown = computeCartPricingBreakdown(entries, itemById, activePricing);
    return {
      count: breakdown.count,
      subtotal: breakdown.subtotal,
      discountAmount: breakdown.discountAmount,
      taxName: breakdown.taxName,
      taxRate: breakdown.taxRate,
      taxAmount: breakdown.taxAmount,
      total: breakdown.totalAmount,
    };
  };

  const render = () => {
    const { count, subtotal, discountAmount, taxName, taxRate, taxAmount, total } = getTotals();

    if (headerBadgeEl) {
      headerBadgeEl.textContent = String(count);
      headerBadgeEl.toggleAttribute("hidden", count === 0);
    }
    if (totalCountEl) totalCountEl.textContent = String(count);
    if (subtotalEl) subtotalEl.textContent = formatINR(subtotal);
    if (discountRowEl && discountEl) {
      discountRowEl.hidden = discountAmount <= 0;
      discountEl.textContent = `-${formatINR(discountAmount)}`;
    }
    if (taxLabelEl) {
      taxLabelEl.textContent = taxRate > 0 ? `Tax (${taxName} ${taxRate}%)` : "Tax";
    }
    if (taxEl) taxEl.textContent = formatINR(taxAmount);
    if (totalEl) totalEl.textContent = formatINR(total);
    if (mobileSummaryEl) {
      mobileSummaryEl.textContent =
        count === 1 ? `1 item · ${formatINR(total)}` : `${count} items · ${formatINR(total)}`;
    }
    if (mobileBarEl && !panelEl?.classList.contains("is-mobile-open")) {
      mobileBarEl.hidden = count === 0;
    }
    if (clearBtn) clearBtn.disabled = count === 0 || submittingOrder;

    const availability = cafeSettings
      ? evaluateCustomerOrderingAvailability(cafeSettings, subtotal)
      : { canOrder: true, reasonCode: "default", message: "" };

    if (placeOrderBtn) {
      placeOrderBtn.disabled = count === 0 || submittingOrder || !availability.canOrder;
    }

    if (noticeEl) {
      if (cafeSettings?.hasSavedRecord) {
        const prepLine = `Est. prep ~${cafeSettings.estimatedPrepMinutes} mins.`;
        const minLine =
          cafeSettings.minOrderAmount > 0
            ? ` Min order ${cafeSettings.currencySymbol || "₹"}${cafeSettings.minOrderAmount}.`
            : "";
        const extraMsg = availability.message ? ` ${availability.message}` : "";
        noticeEl.textContent = `${prepLine}${minLine}${extraMsg}`.trim();
      } else {
        noticeEl.textContent = "Sign in to sync live tax rates and submit orders directly to the kitchen.";
      }
    }

    if (!listEl || !emptyEl) return;

    const visibleRows = entries
      .map((entry) => {
        const item = itemById.get(entry.id);
        if (!item) return null;
        const variantLabel = String(entry.variantLabel || "");
        const unitPrice = effectiveItemPrice(item, variantLabel);
        const displayTitle = variantLabel ? `${item.name} (${variantLabel})` : item.name;

        const li = document.createElement("li");
        li.className = "cart-item-row";

        const img = document.createElement("img");
        img.className = "cart-item-thumb";
        img.src = item.imageURL || item.image;
        img.alt = displayTitle;
        img.width = 72;
        img.height = 54;
        img.loading = "lazy";
        img.decoding = "async";

        const info = document.createElement("div");
        info.className = "cart-item-info";

        const title = document.createElement("strong");
        title.className = "cart-item-name";
        title.textContent = displayTitle;

        const priceLine = document.createElement("span");
        priceLine.className = "cart-item-unit";
        priceLine.textContent = `${formatINR(unitPrice)} × ${entry.qty} = ${formatINR(unitPrice * entry.qty)}`;

        info.append(title, priceLine);

        const controls = document.createElement("div");
        controls.className = "cart-qty-controls";

        const decBtn = document.createElement("button");
        decBtn.type = "button";
        decBtn.className = "qty-btn";
        decBtn.setAttribute("aria-label", `Decrease quantity of ${displayTitle}`);
        decBtn.textContent = "−";
        decBtn.addEventListener("click", () => updateQuantity(item.id, -1, variantLabel));

        const qtySpan = document.createElement("span");
        qtySpan.className = "qty-value";
        qtySpan.textContent = String(entry.qty);

        const incBtn = document.createElement("button");
        incBtn.type = "button";
        incBtn.className = "qty-btn";
        incBtn.setAttribute("aria-label", `Increase quantity of ${displayTitle}`);
        incBtn.textContent = "+";
        incBtn.addEventListener("click", () => updateQuantity(item.id, 1, variantLabel));

        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "cart-remove-btn";
        removeBtn.setAttribute("aria-label", `Remove ${displayTitle} from cart`);
        removeBtn.textContent = "Remove";
        removeBtn.addEventListener("click", () => removeItem(item.id, variantLabel));

        controls.append(decBtn, qtySpan, incBtn, removeBtn);
        li.append(img, info, controls);
        return li;
      })
      .filter(Boolean);

    if (visibleRows.length === 0) {
      listEl.replaceChildren();
      emptyEl.hidden = false;
      return;
    }

    emptyEl.hidden = true;
    listEl.replaceChildren(...visibleRows);
  };

  /**
   * Updates available menu catalog items when Firestore syncs changes from Super Master.
   */
  const setCatalogItems = (items = []) => {
    itemById.clear();
    items.forEach((item) => {
      const id = item.itemId || item.id;
      if (id && item.isAvailable !== false && item.isArchived !== true) {
        itemById.set(id, { ...item, id });
      }
    });
    catalogSynced = true;
    entries = entries.filter((entry) => itemById.has(entry.id));
    persist();
    render();
  };

  const addItem = (itemId, variantLabel = "") => {
    const item = itemById.get(itemId);
    if (!item || item.isAvailable === false) return;

    const fallbackVariant =
      Array.isArray(item.variants) && item.variants.length > 0 ? item.variants[0].label : "";
    const cleanVar = String(variantLabel || fallbackVariant || "").trim();
    const maxItems = ORDER_CHECKOUT_BACKEND_URL ? 50 : MAX_RULE_VERIFIED_ORDER_ITEMS;
    const idx = entries.findIndex(
      (entry) => entry.id === itemId && String(entry.variantLabel || "") === cleanVar
    );
    if (idx >= 0) {
      if (entries[idx].qty >= 50) {
        showToast({
          title: "Quantity Limit",
          message: "Maximum quantity per line item is 50.",
          variant: "warning",
        });
        return;
      }
      entries = entries.with(idx, { ...entries[idx], qty: entries[idx].qty + 1 });
    } else {
      if (entries.length >= maxItems) {
        showToast({
          title: "Order Limit Reached",
          message: `Orders are limited to ${maxItems} distinct menu items per checkout.`,
          variant: "warning",
        });
        return;
      }
      entries = [...entries, { id: itemId, variantLabel: cleanVar, qty: 1 }];
    }

    persist();
    render();
    const label = cleanVar ? `${item.name} (${cleanVar})` : item.name;
    showToast({
      title: "Added to Cart",
      message: `${label} (${formatINR(effectiveItemPrice(item, cleanVar))})`,
      variant: "success",
    });
  };

  const updateQuantity = (itemId, delta, variantLabel = "") => {
    const cleanVar = String(variantLabel || "").trim();
    const idx = entries.findIndex(
      (entry) => entry.id === itemId && String(entry.variantLabel || "") === cleanVar
    );
    if (idx < 0) return;

    const nextQty = entries[idx].qty + delta;
    if (nextQty > 50) {
      showToast({
        title: "Quantity Limit",
        message: "Maximum quantity per line item is 50.",
        variant: "warning",
      });
      return;
    }
    if (nextQty <= 0) {
      entries = entries.toSpliced(idx, 1);
    } else {
      entries = entries.with(idx, { ...entries[idx], qty: nextQty });
    }

    persist();
    render();
  };

  const removeItem = (itemId, variantLabel = "") => {
    const cleanVar = String(variantLabel || "").trim();
    const item = itemById.get(itemId);
    entries = entries.filter(
      (entry) => !(entry.id === itemId && String(entry.variantLabel || "") === cleanVar)
    );
    persist();
    render();
    if (item) {
      showToast({
        title: "Removed from Cart",
        message: cleanVar ? `${item.name} (${cleanVar})` : item.name,
        variant: "info",
      });
    }
  };

  const clearCart = () => {
    entries = [];
    persist();
    render();
    showToast({
      title: "Temporary Cart Cleared",
      message: "All preview items removed.",
      variant: "info",
    });
  };

  const openDrawer = () => {
    if (panelEl) {
      panelEl.classList.add("is-mobile-open");
      if (backdropEl) {
        backdropEl.hidden = false;
        backdropEl.classList.add("is-open");
      }
      if (mobileBarEl) mobileBarEl.hidden = true;
    } else if (dialog && typeof dialog.showModal === "function") {
      dialog.showModal();
    }
  };

  const closeDrawer = () => {
    if (panelEl) {
      panelEl.classList.remove("is-mobile-open");
      if (backdropEl) {
        backdropEl.classList.remove("is-open");
        backdropEl.hidden = true;
      }
      if (mobileBarEl) mobileBarEl.hidden = getTotals().count === 0;
    }
    if (dialog?.open) {
      dialog.close();
    }
  };

  document.querySelectorAll("[data-open-cart]").forEach((btn) => {
    btn.addEventListener("click", openDrawer);
  });

  document.querySelectorAll("[data-close-cart]").forEach((btn) => {
    btn.addEventListener("click", closeDrawer);
  });
  backdropEl?.addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && panelEl?.classList.contains("is-mobile-open")) {
      closeDrawer();
    }
  });

  clearBtn?.addEventListener("click", clearCart);

  placeOrderBtn?.addEventListener("click", async () => {
    if (submittingOrder || entries.length === 0) return;
    submittingOrder = true;
    activeSubmissionToken = activeSubmissionToken || `${Date.now()}`;
    placeOrderBtn.disabled = true;
    placeOrderBtn.textContent = "Placing Order...";
    setCheckoutBanner("", "");

    try {
      const orderType = orderTypeSelect?.value || "Table Dine-In";
      const tableNumber = orderType === "Table Dine-In" ? tableSelect?.value || "Table 01" : "";
      const notes = orderNotesInput?.value || "";
      const created = await placeCustomerOrderFromCart(entries, {
        orderType,
        tableNumber,
        notes,
        submissionToken: activeSubmissionToken,
      });
      entries = [];
      if (orderNotesInput) orderNotesInput.value = "";
      activeSubmissionToken = null;
      persist();
      render();
      setCheckoutBanner(
        "success",
        `Order ${created.orderNumber} placed (${formatINR(created.totalAmount)}). Live updates are visible in Order History.`
      );
      showToast({
        title: "Order Confirmed",
        message: `${created.orderNumber} recorded in Cloud Firestore.`,
        variant: "success",
      });
      onOrderPlaced?.(created);
    } catch (err) {
      if (err?.code === "cafeorbit/auth-required") {
        setCheckoutBanner("error", "Please sign in via Login before placing an order.");
      } else {
        setCheckoutBanner("error", err?.message || "Unable to submit order to Cloud Firestore.");
      }
      if (err?.code !== "cafeorbit/duplicate-order") {
        activeSubmissionToken = null;
      }
    } finally {
      submittingOrder = false;
      placeOrderBtn.textContent = "Place Order";
      render();
    }
  });

  render();

  const setCafeSettings = (settings) => {
    cafeSettings = settings || null;
    render();
  };

  const setCheckoutPricing = (pricing) => {
    checkoutPricing = pricing || null;
    render();
  };

  return {
    addItem,
    updateQuantity,
    removeItem,
    clearCart,
    openDrawer,
    closeDrawer,
    getTotals,
    setCatalogItems,
    setCafeSettings,
    setCheckoutPricing,
    isCatalogSynced: () => catalogSynced,
  };
}

function loadRawStoredCart() {
  try {
    const raw = sessionStorage.getItem(CART_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry) => entry && typeof entry.id === "string" && Number.isInteger(entry.qty) && entry.qty > 0)
      .map((entry) => ({
        id: entry.id,
        variantLabel: typeof entry.variantLabel === "string" ? entry.variantLabel : "",
        qty: entry.qty,
      }));
  } catch {
    return [];
  }
}
