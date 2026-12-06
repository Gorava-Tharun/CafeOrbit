import { slugifyId } from "./menu-validation.js";
import { toDateSafe } from "./super-master-analytics.js";

/**
 * Allowed measurement units and standard cafe inventory categories.
 */
export const INVENTORY_UNITS = Object.freeze([
  "kg",
  "gram",
  "litre",
  "ml",
  "pieces",
  "packets",
]);

export const INVENTORY_CATEGORIES = Object.freeze([
  "Coffee & Espresso",
  "Tea & Botanicals",
  "Dairy & Plant Milk",
  "Syrups & Sauces",
  "Bakery & Pastries",
  "Kitchen & Produce",
  "Cold Beverages",
  "Packaging & Supplies",
]);

const SKU_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{1,23}$/;

export function computeStockStatus(currentQuantity, minStockQuantity) {
  const qty = Number(currentQuantity);
  const minQty = Number(minStockQuantity);
  if (!Number.isFinite(qty) || qty <= 0) {
    return { key: "out_of_stock", label: "Out of Stock", badgeClass: "badge-error" };
  }
  if (Number.isFinite(minQty) && qty <= minQty) {
    return { key: "low_stock", label: "Low Stock", badgeClass: "badge-warning" };
  }
  return { key: "in_stock", label: "In Stock", badgeClass: "badge-success" };
}

export function normalizeInventoryItem(docData) {
  const id = docData?.itemId || docData?.id || "";
  const currentQuantity = Math.max(0, Number(docData?.currentQuantity) || 0);
  const minStockQuantity = Math.max(0, Number(docData?.minStockQuantity) || 0);
  const purchasePrice = Math.max(0, Number(docData?.purchasePrice) || 0);
  const status = computeStockStatus(currentQuantity, minStockQuantity);

  return {
    id,
    itemId: id,
    name: String(docData?.name || "Inventory Item"),
    sku: String(docData?.sku || id).toUpperCase(),
    category: String(docData?.category || "Other"),
    unit: INVENTORY_UNITS.includes(docData?.unit) ? docData.unit : "pieces",
    currentQuantity,
    minStockQuantity,
    purchasePrice,
    stockValue: currentQuantity * purchasePrice,
    supplierRef: String(docData?.supplierRef || ""),
    expiryDate: String(docData?.expiryDate || ""),
    isArchived: Boolean(docData?.isArchived),
    status,
    createdAt: docData?.createdAt || null,
    updatedAt: docData?.updatedAt || null,
  };
}

/**
 * Computes the 4 real-data Inventory Dashboard summary metrics.
 */
export function computeInventoryMetrics(rawItems = []) {
  const activeItems = rawItems
    .map(normalizeInventoryItem)
    .filter((item) => !item.isArchived);

  let totalValue = 0;
  let lowStockCount = 0;
  let outOfStockCount = 0;

  for (const item of activeItems) {
    totalValue += item.stockValue;
    if (item.status.key === "out_of_stock") outOfStockCount += 1;
    else if (item.status.key === "low_stock") lowStockCount += 1;
  }

  return {
    totalItems: activeItems.length,
    totalStockValue: totalValue,
    lowStockItems: lowStockCount,
    outOfStockItems: outOfStockCount,
    alertItems: activeItems.filter(
      (i) => i.status.key === "low_stock" || i.status.key === "out_of_stock"
    ),
  };
}

/**
 * Validates Add/Edit Inventory Item form input (never allows negative qty/price or duplicate SKU).
 */
export function validateInventoryItemDraft(
  input,
  existingItems = [],
  { mode = "create", currentId = null } = {}
) {
  const errors = {};
  const name = String(input?.name || "").trim();
  const sku = String(input?.sku || "").trim().toUpperCase();
  const category = String(input?.category || "").trim();
  const unit = String(input?.unit || "").trim();
  const supplierRef = String(input?.supplierRef || "").trim();
  const expiryDate = String(input?.expiryDate || "").trim();

  const currentQuantity = Number(input?.currentQuantity);
  const minStockQuantity = Number(input?.minStockQuantity);
  const purchasePrice = Number(input?.purchasePrice);

  if (name.length < 2) {
    errors.name = "Item name is required (at least 2 characters).";
  }

  if (!sku || !SKU_REGEX.test(sku)) {
    errors.sku = "SKU must be 2–24 letters, numbers, hyphens, or underscores (e.g. SKU-COF-01).";
  } else {
    const duplicateSku = existingItems.some(
      (item) =>
        (item.itemId || item.id) !== currentId &&
        String(item.sku || "").trim().toUpperCase() === sku
    );
    if (duplicateSku) {
      errors.sku = `SKU "${sku}" is already used by another inventory item.`;
    }
  }

  if (category.length < 2) {
    errors.category = "Select or enter an inventory category.";
  }

  if (!INVENTORY_UNITS.includes(unit)) {
    errors.unit = "Unit must be kg, gram, litre, ml, pieces, or packets.";
  }

  if (
    input?.currentQuantity === "" ||
    input?.currentQuantity === null ||
    input?.currentQuantity === undefined ||
    !Number.isFinite(currentQuantity) ||
    currentQuantity < 0
  ) {
    errors.currentQuantity = "Current quantity must be 0 or greater.";
  }

  if (
    input?.minStockQuantity === "" ||
    input?.minStockQuantity === null ||
    input?.minStockQuantity === undefined ||
    !Number.isFinite(minStockQuantity) ||
    minStockQuantity < 0
  ) {
    errors.minStockQuantity = "Minimum stock quantity must be 0 or greater.";
  }

  if (
    input?.purchasePrice === "" ||
    input?.purchasePrice === null ||
    input?.purchasePrice === undefined ||
    !Number.isFinite(purchasePrice) ||
    purchasePrice < 0
  ) {
    errors.purchasePrice = "Purchase price per unit must be ₹0 or greater.";
  }

  if (expiryDate && Number.isNaN(new Date(`${expiryDate}T00:00:00Z`).getTime())) {
    errors.expiryDate = "Enter a valid expiry date.";
  }

  const itemId =
    mode === "edit" && currentId
      ? currentId
      : slugifyId(sku || name);

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    sanitized: {
      itemId,
      name,
      sku,
      category,
      unit,
      currentQuantity: Number.isFinite(currentQuantity) ? Number(currentQuantity.toFixed(3)) : 0,
      minStockQuantity: Number.isFinite(minStockQuantity) ? Number(minStockQuantity.toFixed(3)) : 0,
      purchasePrice: Number.isFinite(purchasePrice) ? Number(purchasePrice.toFixed(2)) : 0,
      supplierRef,
      expiryDate,
    },
  };
}

/**
 * Validates and previews Stock In or Stock Out mutations before atomic Firestore write.
 */
export function validateStockMovementDraft(item, input) {
  const errors = {};
  const type = input?.type === "stock_out" ? "stock_out" : "stock_in";
  const quantity = Number(input?.quantity);
  const reason = String(input?.reason || "").trim();
  const hasCost =
    input?.purchaseCost !== "" &&
    input?.purchaseCost !== null &&
    input?.purchaseCost !== undefined;
  const purchaseCost = hasCost ? Number(input?.purchaseCost) : null;

  const previousQuantity = Math.max(0, Number(item?.currentQuantity) || 0);

  if (!Number.isFinite(quantity) || quantity <= 0) {
    errors.quantity = "Quantity must be greater than 0.";
  } else if (type === "stock_out" && quantity > previousQuantity) {
    errors.quantity = `Cannot remove ${quantity} ${item?.unit || "units"} — only ${previousQuantity} in stock.`;
  }

  if (type === "stock_out" && reason.length < 3) {
    errors.reason = "A reason is required when recording Stock Out (at least 3 characters).";
  }

  if (type === "stock_in" && hasCost && (!Number.isFinite(purchaseCost) || purchaseCost < 0)) {
    errors.purchaseCost = "Purchase cost must be ₹0 or greater.";
  }

  const newQuantity =
    type === "stock_in"
      ? Number((previousQuantity + (Number.isFinite(quantity) ? quantity : 0)).toFixed(3))
      : Number((previousQuantity - (Number.isFinite(quantity) ? quantity : 0)).toFixed(3));

  if (newQuantity < 0 && !errors.quantity) {
    errors.quantity = "Stock quantity cannot become negative.";
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    preview: {
      type,
      quantity: Number.isFinite(quantity) ? Number(quantity.toFixed(3)) : 0,
      previousQuantity,
      newQuantity: Math.max(0, newQuantity),
      purchaseCost: type === "stock_in" && hasCost && Number.isFinite(purchaseCost)
        ? Number(purchaseCost.toFixed(2))
        : null,
      reason: reason || (type === "stock_in" ? "Stock received" : ""),
    },
  };
}

export function filterInventoryItems(
  rawItems = [],
  { search = "", category = "all", status = "all" } = {}
) {
  const query = String(search || "").trim().toLowerCase();
  return rawItems
    .map(normalizeInventoryItem)
    .filter((item) => {
      if (status === "archived") {
        if (!item.isArchived) return false;
      } else {
        if (item.isArchived) return false;
        if (status !== "all" && item.status.key !== status) return false;
      }
      if (category !== "all" && item.category !== category) return false;
      if (!query) return true;
      return [item.name, item.sku, item.category, item.supplierRef]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(query);
    });
}

export function sortInventoryTransactions(transactions = []) {
  return [...transactions].sort((a, b) => {
    const tA = toDateSafe(a.createdAt)?.getTime() || 0;
    const tB = toDateSafe(b.createdAt)?.getTime() || 0;
    return tB - tA;
  });
}
