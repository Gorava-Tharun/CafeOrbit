import { validateEmailFormat } from "./validation.js";
import { slugifyId } from "./menu-validation.js";
import { toDateSafe } from "./super-master-analytics.js";

const SUPPLIER_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{1,23}$/;
const PHONE_CHARS_REGEX = /^[+]?[\d\s\-()]{8,18}$/;
const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

export function validateSupplierIdFormat(value) {
  return SUPPLIER_ID_REGEX.test(String(value || "").trim());
}

export function validateSupplierPhone(value) {
  const raw = String(value || "").trim();
  if (!PHONE_CHARS_REGEX.test(raw)) return false;
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 15;
}

export function validateGstNumber(value) {
  const cleaned = String(value || "").trim().toUpperCase();
  if (!cleaned) return true; // Optional
  return GSTIN_REGEX.test(cleaned);
}

export function parseSuppliedCategories(raw) {
  if (Array.isArray(raw)) {
    return raw.map((c) => String(c || "").trim()).filter(Boolean);
  }
  return String(raw || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function normalizeSupplierRecord(docData) {
  const id = docData?.supplierId || docData?.id || "";
  const categories = parseSuppliedCategories(docData?.categories);
  return {
    id,
    supplierId: String(docData?.supplierId || id).toUpperCase(),
    name: String(docData?.name || docData?.companyName || "Supplier"),
    contactPerson: String(docData?.contactPerson || ""),
    phone: String(docData?.phone || ""),
    email: String(docData?.email || ""),
    address: String(docData?.address || ""),
    categories,
    gstNumber: String(docData?.gstNumber || "").toUpperCase(),
    notes: String(docData?.notes || ""),
    isActive: docData?.isActive !== false && String(docData?.status || "active").toLowerCase() !== "inactive",
    createdAt: docData?.createdAt || null,
    updatedAt: docData?.updatedAt || null,
  };
}

/**
 * Validates Add/Edit Supplier form input (required fields, phone, optional email/GST, unique Supplier ID).
 */
export function validateSupplierDraft(
  input,
  existingSuppliers = [],
  { mode = "create", currentId = null } = {}
) {
  const errors = {};
  const supplierId = String(input?.supplierId || "").trim().toUpperCase();
  const name = String(input?.name || "").trim();
  const contactPerson = String(input?.contactPerson || "").trim();
  const phone = String(input?.phone || "").trim();
  const email = String(input?.email || "").trim().toLowerCase();
  const address = String(input?.address || "").trim();
  const categories = parseSuppliedCategories(input?.categories);
  const gstNumber = String(input?.gstNumber || "").trim().toUpperCase();
  const notes = String(input?.notes || "").trim();
  const isActive = input?.isActive !== false && input?.isActive !== "inactive";

  if (!supplierId || !validateSupplierIdFormat(supplierId)) {
    errors.supplierId = "Supplier ID must be 2–24 letters, numbers, hyphens, or underscores (e.g. SUP-001).";
  } else {
    const duplicateId = existingSuppliers.some((s) => {
      const existingDocId = s.id || s.supplierId;
      const existingCode = String(s.supplierId || s.id || "").trim().toUpperCase();
      if (existingDocId === currentId || existingCode === String(currentId || "").toUpperCase()) {
        return false;
      }
      return existingCode === supplierId;
    });
    if (duplicateId) {
      errors.supplierId = `Supplier ID "${supplierId}" already exists.`;
    }
  }

  if (name.length < 2) {
    errors.name = "Supplier name is required (at least 2 characters).";
  } else {
    const duplicateName = existingSuppliers.some((s) => {
      const existingDocId = s.id || s.supplierId;
      if (existingDocId === currentId) return false;
      return String(s.name || "").trim().toLowerCase() === name.toLowerCase();
    });
    if (duplicateName) {
      errors.name = `A supplier named "${name}" already exists.`;
    }
  }

  if (contactPerson.length < 2) {
    errors.contactPerson = "Contact person name is required (at least 2 characters).";
  }

  if (!phone || !validateSupplierPhone(phone)) {
    errors.phone = "Enter a valid 10–15 digit phone number (e.g. +91 98765 43210).";
  }

  if (email && !validateEmailFormat(email)) {
    errors.email = "Enter a valid email address or leave blank.";
  }

  if (address.length < 5) {
    errors.address = "Business address is required (at least 5 characters).";
  }

  if (categories.length === 0) {
    errors.categories = "Enter at least one supplied product or ingredient category.";
  }

  if (gstNumber && !validateGstNumber(gstNumber)) {
    errors.gstNumber = "GST number must match the 15-character GSTIN format (e.g. 27ABCDE1234F1Z5).";
  }

  const docId = mode === "edit" && currentId ? currentId : slugifyId(supplierId || name);

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    sanitized: {
      docId,
      supplierId,
      name,
      contactPerson,
      phone,
      email,
      address,
      categories,
      gstNumber,
      notes,
      isActive,
    },
  };
}

/**
 * Matches whether an inventory item's `supplierRef` points to the given supplier
 * (by `supplierId`, `id`, exact `name`, or `"SUPPLIER_ID — Name"` label).
 */
export function doesInventoryReferenceSupplier(item, supplier) {
  const ref = String(item?.supplierRef || item?.supplierId || "").trim().toLowerCase();
  if (!ref || !supplier) return false;
  const supId = String(supplier.supplierId || supplier.id || "").trim().toLowerCase();
  const supDocId = String(supplier.id || "").trim().toLowerCase();
  const supName = String(supplier.name || "").trim().toLowerCase();

  return (
    (supId && (ref === supId || ref.startsWith(`${supId} `))) ||
    (supDocId && ref === supDocId) ||
    (supName && (ref === supName || ref.includes(supName)))
  );
}

/**
 * Resolves the matching supplier record for an inventory item if present.
 */
export function resolveSupplierForInventoryItem(item, rawSuppliers = []) {
  const suppliers = rawSuppliers.map(normalizeSupplierRecord);
  return suppliers.find((sup) => doesInventoryReferenceSupplier(item, sup)) || null;
}

/**
 * Derives related inventory items and real Stock-In purchase records for a supplier.
 * Never fabricates purchase records.
 */
export function computeSupplierRelations(supplier, rawInventory = [], rawTransactions = []) {
  const normSup = normalizeSupplierRecord(supplier);
  const relatedItems = rawInventory.filter((item) =>
    doesInventoryReferenceSupplier(item, normSup)
  );
  const relatedItemIds = new Set(relatedItems.map((i) => i.itemId || i.id));
  const supIdLower = normSup.supplierId.toLowerCase();
  const supNameLower = normSup.name.toLowerCase();

  const purchaseRecords = rawTransactions
    .filter((tx) => {
      if (tx?.type !== "stock_in") return false;
      const reason = String(tx.reason || "").toLowerCase();
      const txSupId = String(tx.supplierId || "").toLowerCase();
      return (
        relatedItemIds.has(tx.itemId) ||
        (supIdLower && txSupId === supIdLower) ||
        (supIdLower && reason.includes(supIdLower)) ||
        (supNameLower && reason.includes(supNameLower))
      );
    })
    .sort((a, b) => (toDateSafe(b.createdAt)?.getTime() || 0) - (toDateSafe(a.createdAt)?.getTime() || 0));

  const totalPurchaseValue = purchaseRecords.reduce((sum, tx) => {
    const cost = Number(tx?.purchaseCost);
    return Number.isFinite(cost) && cost > 0 ? sum + cost : sum;
  }, 0);

  return {
    relatedItems,
    purchaseRecords,
    totalPurchaseValue,
  };
}

/**
 * Computes real Supplier Dashboard overview KPIs.
 */
export function computeSupplierMetrics(rawSuppliers = [], rawInventory = [], rawTransactions = []) {
  const suppliers = rawSuppliers.map(normalizeSupplierRecord);
  const activeCount = suppliers.filter((s) => s.isActive).length;
  const inactiveCount = suppliers.length - activeCount;

  const purchaseRecordIds = new Set();
  for (const sup of suppliers) {
    const { purchaseRecords } = computeSupplierRelations(sup, rawInventory, rawTransactions);
    for (const tx of purchaseRecords) {
      purchaseRecordIds.add(tx.transactionId || tx.id);
    }
  }

  return {
    totalSuppliers: suppliers.length,
    activeSuppliers: activeCount,
    inactiveSuppliers: inactiveCount,
    totalPurchaseRecords: purchaseRecordIds.size,
  };
}

export function filterSuppliers(rawSuppliers = [], { search = "", status = "all" } = {}) {
  const query = String(search || "").trim().toLowerCase();
  return rawSuppliers
    .map(normalizeSupplierRecord)
    .filter((sup) => {
      if (status === "active" && !sup.isActive) return false;
      if (status === "inactive" && sup.isActive) return false;
      if (!query) return true;
      return [
        sup.supplierId,
        sup.name,
        sup.contactPerson,
        sup.phone,
        sup.email,
        sup.address,
        sup.gstNumber,
        sup.categories.join(" "),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(query);
    });
}
