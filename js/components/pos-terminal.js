import { subscribeToPublicCatalog } from "../services/menu-service.js";
import {
  MAX_RULE_VERIFIED_ORDER_ITEMS,
  ORDER_CHECKOUT_BACKEND_URL,
  createCashierPosOrder,
} from "../services/order-service.js";
import { loadStaffCheckoutSettings } from "../services/cafe-settings-service.js";
import { generateBillFromOrder } from "../services/billing-service.js";
import { openPrintableBillModal } from "./billing-management.js";
import { computeCartPricingBreakdown } from "../utils/billing-validation.js";
import { effectiveItemPrice, isSafeImageUrl } from "../utils/menu-validation.js";
import { createEl, showBanner } from "../utils/dom-helpers.js";
import { formatINR } from "../utils/super-master-analytics.js";
import { showToast } from "./toast.js";

const POS_FALLBACK_IMAGE = "assets/images/food-cortado.jpg";

/**
 * Renders the Cashier Counter POS Terminal (`initCashierPosTerminal`) connected
 * live to Cloud Firestore `menu`, `orders`, and `bills` collections.
 */
export async function initCashierPosTerminal(mount) {
  if (!mount) return () => {};

  const state = {
    categories: [],
    items: [],
    cafeSettings: null,
    loading: true,
    error: null,
    selectedCategory: "all",
    search: "",
    cart: [],
    orderType: "Counter Pickup",
    tableNumber: "Table 01",
    customerName: "Walk-in Guest",
    notes: "",
    discountPercent: 0,
    submitting: false,
  };

  const card = createEl("section", "card");
  card.style.display = "grid";
  card.style.gap = "var(--space-4)";

  const head = createEl("div", "card-header");
  head.style.marginBlockEnd = "0";
  const headInfo = createEl("div");
  headInfo.append(
    createEl("h2", "", "Counter POS Terminal"),
    createEl("p", "hint", "Create walk-in, takeaway, or dine-in counter orders from live menu prices and print receipts immediately.")
  );
  head.append(headInfo, createEl("span", "badge badge-gold", "Live Catalog POS"));

  const shell = createEl("div", "pos-shell");
  const catalogPane = createEl("div");
  catalogPane.style.display = "grid";
  catalogPane.style.gap = "var(--space-3)";

  const controlsBar = createEl("div", "sm-emp-toolbar");
  const searchInput = createEl("input", "input-control");
  searchInput.type = "search";
  searchInput.id = "pos-search-input";
  searchInput.placeholder = "Search menu items for POS...";
  searchInput.setAttribute("aria-label", "Search POS menu items");
  controlsBar.append(searchInput);

  const catPillsWrap = createEl("div", "sm-emp-actions");
  catPillsWrap.id = "pos-category-pills";

  const gridWrap = createEl("div");
  gridWrap.id = "pos-product-grid-wrap";
  catalogPane.append(controlsBar, catPillsWrap, gridWrap);

  const ticketPanel = createEl("aside", "card pos-ticket-panel");
  ticketPanel.setAttribute("aria-label", "Active POS Ticket");

  const ticketHead = createEl("div", "card-header");
  ticketHead.style.marginBlockEnd = "0";
  const ticketTitle = createEl("h3", "", "Current Counter Ticket");
  const clearBtn = createEl("button", "btn btn-ghost btn-sm", "Clear");
  clearBtn.type = "button";
  ticketHead.append(ticketTitle, clearBtn);

  const ticketBanner = createEl("div", "form-banner");
  ticketBanner.hidden = true;
  ticketBanner.setAttribute("role", "status");
  ticketBanner.setAttribute("aria-live", "polite");

  const cartList = createEl("div", "pos-cart-list");

  const formFields = createEl("div");
  formFields.style.display = "grid";
  formFields.style.gap = "var(--space-2)";

  const typeSelect = createEl("select", "select-control");
  typeSelect.id = "pos-order-type";
  typeSelect.setAttribute("aria-label", "POS service type");
  ["Counter Pickup", "Table Dine-In", "Takeaway"].forEach((t) => {
    const opt = createEl("option", "", t);
    opt.value = t;
    typeSelect.append(opt);
  });

  const tableSelect = createEl("select", "select-control");
  tableSelect.id = "pos-table-number";
  tableSelect.setAttribute("aria-label", "Dine-in table number");
  tableSelect.hidden = true;
  for (let i = 1; i <= 12; i += 1) {
    const label = `Table ${String(i).padStart(2, "0")}`;
    const opt = createEl("option", "", label);
    opt.value = label;
    tableSelect.append(opt);
  }

  const guestInput = createEl("input", "input-control");
  guestInput.type = "text";
  guestInput.id = "pos-guest-name";
  guestInput.placeholder = "Guest name (e.g. Walk-in Guest)";
  guestInput.value = state.customerName;
  guestInput.setAttribute("aria-label", "Guest name");

  const notesInput = createEl("input", "input-control");
  notesInput.type = "text";
  notesInput.id = "pos-notes-input";
  notesInput.placeholder = "Kitchen notes (optional)";
  notesInput.setAttribute("aria-label", "POS kitchen notes");

  const discWrap = createEl("div", "orbit-receipt-row");
  discWrap.style.alignItems = "center";
  const discLabel = createEl("label", "hint", "Discount (%)");
  discLabel.htmlFor = "pos-discount-input";
  const discInput = createEl("input", "input-control");
  discInput.type = "number";
  discInput.id = "pos-discount-input";
  discInput.min = "0";
  discInput.max = "50";
  discInput.step = "1";
  discInput.value = "0";
  discInput.style.maxInlineSize = "96px";
  discWrap.append(discLabel, discInput);

  formFields.append(typeSelect, tableSelect, guestInput, notesInput, discWrap);

  const summaryBox = createEl("div", "orbit-receipt-totals");
  const actionRow = createEl("div");
  actionRow.style.display = "grid";
  actionRow.style.gap = "var(--space-2)";
  const sendBtn = createEl("button", "btn btn-secondary", "Send to Kitchen");
  sendBtn.type = "button";
  sendBtn.id = "pos-send-kitchen-btn";
  const settleBtn = createEl("button", "btn btn-primary", "Send & Settle Cash + Print");
  settleBtn.type = "button";
  settleBtn.id = "pos-settle-cash-btn";
  actionRow.append(sendBtn, settleBtn);

  ticketPanel.append(ticketHead, ticketBanner, cartList, formFields, summaryBox, actionRow);
  shell.append(catalogPane, ticketPanel);
  card.append(head, shell);
  mount.replaceChildren(card);

  const addToCart = (item, variantLabel = "") => {
    const cleanVariant = String(variantLabel || "").trim();
    const key = `${item.id}::${cleanVariant}`;
    const unitPrice = effectiveItemPrice(item, cleanVariant);
    const maxItems = ORDER_CHECKOUT_BACKEND_URL ? 50 : MAX_RULE_VERIFIED_ORDER_ITEMS;
    const existing = state.cart.find((c) => c.key === key);
    if (existing) {
      if (existing.qty >= 50) {
        showBanner(ticketBanner, "warning", "Maximum quantity per line item is 50.");
        return;
      }
      existing.qty += 1;
    } else {
      if (state.cart.length >= maxItems) {
        const msg = `POS tickets are limited to ${maxItems} distinct line items per order without a backend checkout service.`;
        showBanner(ticketBanner, "warning", msg);
        showToast({ title: "Ticket Limit Reached", message: msg, variant: "warning" });
        return;
      }
      state.cart.push({
        key,
        id: item.id,
        name: cleanVariant ? `${item.name} (${cleanVariant})` : item.name,
        variantLabel: cleanVariant,
        unitPrice,
        qty: 1,
      });
    }
    showBanner(ticketBanner, "", "");
    renderTicket();
  };

  const renderCategoryPills = () => {
    const pills = [
      { id: "all", name: "All Menu" },
      ...state.categories.map((c) => ({ id: c.categoryId || c.id, name: c.name })),
    ];
    catPillsWrap.replaceChildren(
      ...pills.map((pill) => {
        const active = state.selectedCategory === pill.id;
        const btn = createEl(
          "button",
          `btn btn-sm ${active ? "btn-primary" : "btn-ghost"}`,
          pill.name
        );
        btn.type = "button";
        btn.addEventListener("click", () => {
          state.selectedCategory = pill.id;
          renderCategoryPills();
          renderGrid();
        });
        return btn;
      })
    );
  };

  const renderGrid = () => {
    if (state.loading) {
      gridWrap.replaceChildren(createEl("p", "hint", "Loading live catalog for POS..."));
      return;
    }
    if (state.error) {
      gridWrap.replaceChildren(createEl("div", "sm-chart-empty", state.error));
      return;
    }

    const q = state.search.trim().toLowerCase();
    const visible = state.items.filter((item) => {
      if (!item.available || item.isArchived) return false;
      const matchesCat =
        state.selectedCategory === "all" ||
        item.category === state.selectedCategory ||
        item.categoryId === state.selectedCategory;
      const matchesSearch =
        !q ||
        item.name.toLowerCase().includes(q) ||
        String(item.categoryName || "").toLowerCase().includes(q);
      return matchesCat && matchesSearch;
    });

    if (visible.length === 0) {
      gridWrap.replaceChildren(
        createEl("div", "sm-chart-empty", "No available menu items match your POS filter.")
      );
      return;
    }

    const grid = createEl("div", "pos-product-grid");
    visible.slice(0, 48).forEach((item) => {
      const cardEl = createEl("article", "pos-product-card");
      const img = document.createElement("img");
      img.src = isSafeImageUrl(item.image) ? item.image : POS_FALLBACK_IMAGE;
      img.alt = item.name;
      img.loading = "lazy";
      img.decoding = "async";

      const body = createEl("div", "pos-product-body");
      const meta = createEl("div");
      meta.append(
        createEl("strong", "", item.name),
        createEl("div", "hint", item.categoryName || "Menu")
      );

      let chosenVariant =
        Array.isArray(item.variants) && item.variants.length > 0 ? item.variants[0].label : "";
      const footer = createEl("div");
      footer.style.display = "grid";
      footer.style.gap = "var(--space-2)";

      const priceEl = createEl(
        "strong",
        "",
        formatINR(effectiveItemPrice(item, chosenVariant))
      );

      if (Array.isArray(item.variants) && item.variants.length > 0) {
        const varSelect = createEl("select", "select-control");
        varSelect.setAttribute("aria-label", `Select variant for ${item.name}`);
        item.variants.forEach((v) => {
          const opt = createEl(
            "option",
            "",
            `${v.label} (${formatINR(effectiveItemPrice(item, v.label))})`
          );
          opt.value = v.label;
          varSelect.append(opt);
        });
        varSelect.addEventListener("change", () => {
          chosenVariant = varSelect.value;
          priceEl.textContent = formatINR(effectiveItemPrice(item, chosenVariant));
        });
        footer.append(varSelect);
      }

      const addRow = createEl("div", "orbit-receipt-row");
      addRow.style.alignItems = "center";
      const addBtn = createEl("button", "btn btn-primary btn-sm", "+ Add");
      addBtn.type = "button";
      addBtn.addEventListener("click", () => addToCart(item, chosenVariant));
      addRow.append(priceEl, addBtn);
      footer.append(addRow);

      body.append(meta, footer);
      cardEl.append(img, body);
      grid.append(cardEl);
    });
    gridWrap.replaceChildren(grid);
  };

  const renderTicket = () => {
    const itemLookup = new Map(state.items.map((it) => [it.id || it.itemId, it]));
    if (state.cart.length === 0) {
      cartList.replaceChildren(
        createEl("div", "sm-chart-empty", "Tap any menu item to add it to the POS ticket.")
      );
    } else {
      cartList.replaceChildren(
        ...state.cart.map((entry) => {
          const liveProduct = itemLookup.get(entry.id);
          const unitPrice = liveProduct
            ? effectiveItemPrice(liveProduct, entry.variantLabel || "")
            : entry.unitPrice;
          const row = createEl("div", "notification-item");
          row.style.display = "flex";
          row.style.justifyContent = "space-between";
          row.style.alignItems = "center";
          row.style.gap = "var(--space-2)";

          const info = createEl("div");
          info.append(
            createEl("strong", "", entry.name),
            createEl(
              "div",
              "hint",
              `${formatINR(unitPrice)} × ${entry.qty} = ${formatINR(unitPrice * entry.qty)}`
            )
          );

          const btns = createEl("div", "sm-emp-actions");
          const minus = createEl("button", "btn btn-ghost btn-sm", "−");
          minus.type = "button";
          minus.setAttribute("aria-label", `Decrease ${entry.name}`);
          minus.addEventListener("click", () => {
            entry.qty -= 1;
            if (entry.qty <= 0) state.cart = state.cart.filter((c) => c.key !== entry.key);
            renderTicket();
          });
          const plus = createEl("button", "btn btn-ghost btn-sm", "+");
          plus.type = "button";
          plus.setAttribute("aria-label", `Increase ${entry.name}`);
          plus.addEventListener("click", () => {
            if (entry.qty >= 50) {
              showBanner(ticketBanner, "warning", "Maximum quantity per line item is 50.");
              return;
            }
            entry.qty += 1;
            renderTicket();
          });
          btns.append(minus, plus);
          row.append(info, btns);
          return row;
        })
      );
    }

    const pricing = computeCartPricingBreakdown(
      state.cart,
      itemLookup,
      state.cafeSettings || {},
      { discountPercent: state.discountPercent, maxDiscountPercent: 50 }
    );
    const taxLabel = pricing.taxRate > 0 ? `Tax (${pricing.taxName} ${pricing.taxRate}%)` : "Tax";

    summaryBox.replaceChildren();
    [
      ["Subtotal", formatINR(pricing.subtotal)],
      [
        `Discount (${pricing.appliedDiscountPercent}%)`,
        pricing.discountAmount > 0 ? `-${formatINR(pricing.discountAmount)}` : formatINR(0),
      ],
      [taxLabel, formatINR(pricing.taxAmount)],
      ["Total", formatINR(pricing.totalAmount)],
    ].forEach(([k, v], idx) => {
      const r = createEl("div", idx === 3 ? "orbit-receipt-row orbit-receipt-grand" : "orbit-receipt-row");
      r.append(createEl("span", "", k), createEl("strong", "", v));
      summaryBox.append(r);
    });

    const disabled = state.submitting || state.cart.length === 0;
    sendBtn.disabled = disabled;
    settleBtn.disabled = disabled;
    clearBtn.disabled = state.submitting || state.cart.length === 0;
  };

  const submitPosTicket = async ({ settleCash }) => {
    if (state.submitting || state.cart.length === 0) return;
    state.submitting = true;
    showBanner(ticketBanner, "", "");
    renderTicket();
    try {
      const created = await createCashierPosOrder(
        state.cart.map((c) => ({
          id: c.id,
          qty: c.qty,
          variantLabel: c.variantLabel,
        })),
        {
          orderType: state.orderType,
          tableNumber: state.tableNumber,
          customerName: state.customerName,
          notes: state.notes,
          discountPercent: state.discountPercent,
          submissionToken: `pos-${Date.now()}`,
        }
      );

      if (settleCash) {
        const bill = await generateBillFromOrder(created.orderId, {
          paymentMethod: "cash",
          markCashPaid: true,
        });
        openPrintableBillModal(bill);
        showToast({
          title: "POS Ticket Settled",
          message: `${bill.billNumber} paid in cash and sent to kitchen.`,
          variant: "success",
        });
      } else {
        showToast({
          title: "POS Order Sent",
          message: `${created.orderNumber} queued in kitchen (${formatINR(created.totalAmount)}).`,
          variant: "success",
        });
      }

      state.cart = [];
      state.notes = "";
      notesInput.value = "";
      state.discountPercent = 0;
      discInput.value = "0";
      showBanner(
        ticketBanner,
        "success",
        `Created ${created.orderNumber} (${formatINR(created.totalAmount)}) in Cloud Firestore.`
      );
    } catch (err) {
      showBanner(ticketBanner, "error", err?.message || "Failed to create POS ticket.");
    } finally {
      state.submitting = false;
      renderTicket();
    }
  };

  searchInput.addEventListener("input", () => {
    state.search = searchInput.value;
    renderGrid();
  });
  typeSelect.addEventListener("change", () => {
    state.orderType = typeSelect.value;
    tableSelect.hidden = state.orderType !== "Table Dine-In";
  });
  tableSelect.addEventListener("change", () => {
    state.tableNumber = tableSelect.value;
  });
  guestInput.addEventListener("input", () => {
    state.customerName = guestInput.value;
  });
  notesInput.addEventListener("input", () => {
    state.notes = notesInput.value;
  });
  discInput.addEventListener("input", () => {
    state.discountPercent = Math.min(50, Math.max(0, Number(discInput.value) || 0));
    renderTicket();
  });
  clearBtn.addEventListener("click", () => {
    state.cart = [];
    showBanner(ticketBanner, "", "");
    renderTicket();
  });
  sendBtn.addEventListener("click", () => submitPosTicket({ settleCash: false }));
  settleBtn.addEventListener("click", () => submitPosTicket({ settleCash: true }));

  renderTicket();

  loadStaffCheckoutSettings()
    .then((settings) => {
      state.cafeSettings = settings;
      renderTicket();
    })
    .catch(() => {});

  const unsubscribe = await subscribeToPublicCatalog({
    onUpdate: ({ categories, items, catError }) => {
      state.loading = false;
      state.error = catError?.message || null;
      state.categories = Array.isArray(categories) ? categories : [];
      state.items = Array.isArray(items) ? items : [];
      renderCategoryPills();
      renderGrid();
    },
    onError: (err) => {
      state.loading = false;
      state.error = err?.message || "Unable to load live catalog.";
      renderGrid();
    },
  });

  return typeof unsubscribe === "function" ? unsubscribe : () => {};
}
