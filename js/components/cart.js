import { formatINR } from "../utils/super-master-analytics.js";
import { effectiveItemPrice } from "../utils/menu-validation.js";
import { placeCustomerOrderFromCart } from "../services/order-service.js";
import { evaluateCustomerOrderingAvailability } from "../utils/cafe-settings-validation.js";
import { showToast } from "./toast.js";

const CART_STORAGE_KEY = "cafeorbit-temp-cart-v1";

/**
 * Temporary Frontend Cart Manager.
 * Synchronizes product availability and prices from the live Firestore menu catalog.
 * Manages local browser cart preview only — does not submit orders or process payments.
 */
export function createCartManager() {
  const itemById = new Map();
  let entries = loadRawStoredCart();
  let catalogSynced = false;
  let cafeSettings = null;

  const dialog = document.getElementById("cart-dialog");
  const listEl = document.getElementById("cart-items-list");
  const emptyEl = document.getElementById("cart-empty-state");
  const subtotalEl = document.getElementById("cart-subtotal-value");
  const totalCountEl = document.getElementById("cart-total-items");
  const headerBadgeEl = document.getElementById("header-cart-count");
  const clearBtn = document.getElementById("cart-clear-btn");
  const placeOrderBtn = document.getElementById("cart-place-order-btn");
  const orderTypeSelect = document.getElementById("cart-order-type");
  const tableWrap = document.getElementById("cart-table-wrap");
  const tableSelect = document.getElementById("cart-table-number");
  const orderNotesInput = document.getElementById("cart-order-notes");
  const checkoutBanner = document.getElementById("cart-checkout-banner");
  let activeSubmissionToken = null;
  let submittingOrder = false;

  const syncTableWrap = () => {
    if (!tableWrap || !orderTypeSelect) return;
    tableWrap.hidden = orderTypeSelect.value !== "Table Dine-In";
  };
  orderTypeSelect?.addEventListener("change", syncTableWrap);
  syncTableWrap();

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
    let count = 0;
    let subtotal = 0;
    for (const entry of entries) {
      const product = itemById.get(entry.id);
      if (!product) continue;
      count += entry.qty;
      subtotal += effectiveItemPrice(product, entry.variantLabel || "") * entry.qty;
    }
    return { count, subtotal };
  };

  const render = () => {
    const { count, subtotal } = getTotals();

    if (headerBadgeEl) {
      headerBadgeEl.textContent = String(count);
      headerBadgeEl.toggleAttribute("hidden", count === 0);
    }
    if (totalCountEl) totalCountEl.textContent = String(count);
    if (subtotalEl) subtotalEl.textContent = formatINR(subtotal);
    if (clearBtn) clearBtn.disabled = count === 0 || submittingOrder;

    const availability = cafeSettings
      ? evaluateCustomerOrderingAvailability(cafeSettings, subtotal)
      : { canOrder: true, reasonCode: "default", message: "" };

    if (placeOrderBtn) {
      placeOrderBtn.disabled = count === 0 || submittingOrder || !availability.canOrder;
    }

    const cartNotice = dialog?.querySelector(".cart-demo-notice");
    if (cartNotice && cafeSettings?.hasSavedRecord) {
      const prepLine = `Estimated preparation time: ~${cafeSettings.estimatedPrepMinutes} mins.`;
      const minLine =
        cafeSettings.minOrderAmount > 0
          ? ` Minimum order: ${cafeSettings.currencySymbol || "₹"}${cafeSettings.minOrderAmount}.`
          : "";
      const extraMsg = availability.message ? ` ${availability.message}` : "";
      cartNotice.textContent = `${prepLine}${minLine}${extraMsg}`.trim();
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

    const cleanVar = String(variantLabel || "").trim();
    const idx = entries.findIndex(
      (entry) => entry.id === itemId && String(entry.variantLabel || "") === cleanVar
    );
    if (idx >= 0) {
      entries = entries.with(idx, { ...entries[idx], qty: entries[idx].qty + 1 });
    } else {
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
    if (dialog && typeof dialog.showModal === "function") {
      dialog.showModal();
    }
  };

  document.querySelectorAll("[data-open-cart]").forEach((btn) => {
    btn.addEventListener("click", openDrawer);
  });

  dialog?.querySelectorAll("[data-close-cart]").forEach((btn) => {
    btn.addEventListener("click", () => dialog.close());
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
      const orderType = orderTypeSelect?.value || "Counter Pickup";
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
        `Order ${created.orderNumber} placed (${formatINR(created.totalAmount)}). Track live status in your Customer Portal (user.html).`
      );
      showToast({
        title: "Order Confirmed",
        message: `${created.orderNumber} recorded in Cloud Firestore.`,
        variant: "success",
      });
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

  return {
    addItem,
    updateQuantity,
    removeItem,
    clearCart,
    openDrawer,
    getTotals,
    setCatalogItems,
    setCafeSettings,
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
