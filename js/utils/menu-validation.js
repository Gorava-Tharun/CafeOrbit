/**
 * Menu & Category validation, normalization, filtering, and pricing helpers
 * shared by Super Master Menu Management and the Customer Storefront.
 */

export const FOOD_TYPES = Object.freeze(["Vegetarian", "Non-Vegetarian", "Egg"]);

export const SUGGESTED_CATEGORIES = Object.freeze([
  "Coffee",
  "Tea",
  "Cold Beverages",
  "Milkshakes",
  "Snacks",
  "Burgers",
  "Sandwiches",
  "Desserts",
  "Breakfast",
]);

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

/**
 * Generates a URL-safe slug identifier from a name.
 */
export function slugifyId(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

/**
 * Validates that an image URL/path is either a relative CafeOrbit asset path or https/http URL.
 */
export function isSafeImageUrl(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return false;
  if (/^assets\/images\/[A-Za-z0-9._/-]+$/.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function validateMenuImageFile(file) {
  if (!file) return { valid: true, error: "" };
  if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
    return { valid: false, error: "Image must be JPEG, PNG, or WebP format." };
  }
  if (file.size <= 0 || file.size > MAX_IMAGE_BYTES) {
    return { valid: false, error: "Image size must be 5 MB or smaller." };
  }
  return { valid: true, error: "" };
}

export function validateCategoryDraft(
  input,
  existingCategories = [],
  { mode = "create", currentId = null } = {}
) {
  const errors = {};
  const name = String(input?.name || "").trim();
  const description = String(input?.description ?? input?.tagline ?? "").trim();
  const imageURL = String(input?.imageURL || "").trim();
  const imageFile = input?.imageFile || null;
  const rawOrder = input?.displayOrder;
  const parsedOrder = rawOrder === "" || rawOrder === null || rawOrder === undefined ? 0 : Number(rawOrder);
  const categoryId = mode === "edit" && currentId ? currentId : slugifyId(name);

  if (name.length < 2) {
    errors.name = "Category name is required (at least 2 characters).";
  } else {
    const duplicate = existingCategories.some(
      (cat) =>
        (cat.id || cat.categoryId) !== currentId &&
        (String(cat.name || "").trim().toLowerCase() === name.toLowerCase() ||
          String(cat.id || cat.categoryId || "").toLowerCase() === categoryId)
    );
    if (duplicate) {
      errors.name = `Category "${name}" already exists.`;
    }
  }

  if (!Number.isFinite(parsedOrder) || parsedOrder < 0) {
    errors.displayOrder = "Display order must be a valid number (0 or greater).";
  }

  if (imageFile) {
    const check = validateMenuImageFile(imageFile);
    if (!check.valid) errors.image = check.error;
  } else if (imageURL && !isSafeImageUrl(imageURL)) {
    errors.imageURL = "Provide a valid https:// URL or assets/images/... path.";
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    sanitized: {
      categoryId,
      name,
      description,
      imageURL,
      displayOrder: Number.isFinite(parsedOrder) && parsedOrder >= 0 ? Math.round(parsedOrder) : 0,
      isActive: input?.isActive !== false && input?.isActive !== "inactive",
    },
  };
}

export function normalizeCategoryRecord(docData) {
  const id = docData?.categoryId || docData?.id || "";
  const imageURL = isSafeImageUrl(docData?.imageURL)
    ? docData.imageURL
    : "assets/images/food-cortado.jpg";
  return {
    id,
    categoryId: id,
    name: String(docData?.name || id || "Category"),
    description: String(docData?.description ?? docData?.tagline ?? ""),
    imageURL,
    displayOrder: Number.isFinite(Number(docData?.displayOrder)) ? Number(docData.displayOrder) : 0,
    isActive: docData?.isActive !== false,
  };
}

export function checkCategoryDeletionSafety(categoryId, menuItems = []) {
  const matching = menuItems.filter((item) => item.categoryId === categoryId);
  return {
    safe: matching.length === 0,
    referencedCount: matching.length,
    referencingNames: matching.slice(0, 3).map((m) => m.name || m.itemId || m.id),
  };
}

export function filterAndSortCategories(
  categories = [],
  menuItems = [],
  { search = "", sort = "order-asc" } = {}
) {
  const query = String(search || "").trim().toLowerCase();
  const countMap = new Map();
  for (const item of menuItems) {
    const cid = item?.categoryId;
    if (cid) countMap.set(cid, (countMap.get(cid) || 0) + 1);
  }

  const normalized = categories.map((raw) => {
    const cat = normalizeCategoryRecord(raw);
    return { ...cat, itemCount: countMap.get(cat.categoryId) || 0 };
  });

  const filtered = query
    ? normalized.filter((cat) =>
        `${cat.name} ${cat.description}`.toLowerCase().includes(query)
      )
    : normalized;

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    switch (sort) {
      case "name-asc":
        return a.name.localeCompare(b.name);
      case "name-desc":
        return b.name.localeCompare(a.name);
      case "items-desc":
        return b.itemCount - a.itemCount || a.name.localeCompare(b.name);
      case "order-asc":
      default:
        return a.displayOrder - b.displayOrder || a.name.localeCompare(b.name);
    }
  });
  return sorted;
}

export function validateMenuItemDraft(
  input,
  { categories = [], existingItems = [], mode = "create", currentId = null } = {}
) {
  const errors = {};
  const name = String(input?.name || "").trim();
  const description = String(input?.description || "").trim();
  const categoryId = String(input?.categoryId || "").trim();
  const foodType = String(input?.foodType || "").trim();
  const price = Number(input?.price);
  const rawDiscount = input?.discountPrice;
  const hasDiscount = rawDiscount !== "" && rawDiscount !== null && rawDiscount !== undefined;
  const discountPrice = hasDiscount ? Number(rawDiscount) : null;
  const preparationTime = Number(input?.preparationTime);
  const imageURL = String(input?.imageURL || "").trim();
  const imageFile = input?.imageFile || null;
  const isAvailable = input?.isAvailable !== false;
  const isFeatured = Boolean(input?.isFeatured);
  const isBestseller = Boolean(input?.isBestseller);
  const variants = normalizeVariants(input?.variants);
  const variantPriceMap = buildVariantPriceMap(variants);

  if (name.length < 2) {
    errors.name = "Item name is required (at least 2 characters).";
  }

  const matchedCategory = categories.find(
    (cat) => (cat.id || cat.categoryId) === categoryId
  );
  if (!categoryId || !matchedCategory) {
    errors.categoryId = "Select a valid existing category.";
  }

  if (description.length < 6) {
    errors.description = "Description is required (at least 6 characters).";
  }

  if (!Number.isFinite(price) || price <= 0) {
    errors.price = "Regular price must be greater than ₹0.";
  }

  if (hasDiscount) {
    if (!Number.isFinite(discountPrice) || discountPrice <= 0) {
      errors.discountPrice = "Discount price must be greater than ₹0.";
    } else if (Number.isFinite(price) && discountPrice > price) {
      errors.discountPrice = "Discount price cannot exceed the regular price.";
    }
  }

  if (!FOOD_TYPES.includes(foodType)) {
    errors.foodType = "Food type must be Vegetarian, Non-Vegetarian, or Egg.";
  }

  if (!Number.isFinite(preparationTime) || preparationTime < 1 || preparationTime > 240) {
    errors.preparationTime = "Preparation time must be between 1 and 240 minutes.";
  }

  const itemId = mode === "edit" && currentId ? currentId : slugifyId(name);
  if (!itemId) {
    errors.name = errors.name || "Item name must contain letters or numbers.";
  }

  // Prevent duplicate item name in the same category (or colliding itemId)
  const duplicate = existingItems.some((item) => {
    const existingId = item.itemId || item.id;
    if (existingId === currentId) return false;
    const sameId = existingId === itemId;
    const sameNameInCat =
      String(item.name || "").trim().toLowerCase() === name.toLowerCase() &&
      String(item.categoryId || "").trim() === categoryId;
    return sameId || sameNameInCat;
  });
  if (duplicate) {
    errors.name = `A menu item matching "${name}" already exists.`;
  }

  if (imageFile) {
    const check = validateMenuImageFile(imageFile);
    if (!check.valid) errors.image = check.error;
  } else if (imageURL) {
    if (!isSafeImageUrl(imageURL)) {
      errors.imageURL = "Provide a valid https:// URL or assets/images/... path.";
    }
  } else if (mode === "create") {
    errors.image = "Upload an item image or provide a valid image URL.";
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    sanitized: {
      itemId,
      name,
      description,
      categoryId,
      categoryName: matchedCategory?.name || "",
      imageURL,
      price: Number.isFinite(price) ? Number(price.toFixed(2)) : 0,
      discountPrice: hasDiscount && Number.isFinite(discountPrice) ? Number(discountPrice.toFixed(2)) : null,
      foodType,
      preparationTime: Number.isFinite(preparationTime) ? Math.round(preparationTime) : 5,
      isAvailable,
      isFeatured,
      isBestseller,
      variants,
      variantPriceMap,
    },
  };
}

export function normalizeVariants(rawVariants, rawVariantPriceMap = null) {
  if (Array.isArray(rawVariants) && rawVariants.length > 0) {
    return rawVariants
      .map((v) => ({
        label: String(v?.label || v?.name || "").trim(),
        priceDelta: Number(v?.priceDelta ?? 0) || 0,
      }))
      .filter((v) => v.label.length > 0 && Number.isFinite(v.priceDelta) && v.priceDelta >= 0);
  }
  if (rawVariantPriceMap && typeof rawVariantPriceMap === "object" && !Array.isArray(rawVariantPriceMap)) {
    return Object.entries(rawVariantPriceMap)
      .map(([label, priceDelta]) => ({
        label: String(label || "").trim(),
        priceDelta: Number(priceDelta ?? 0) || 0,
      }))
      .filter((v) => v.label.length > 0 && Number.isFinite(v.priceDelta) && v.priceDelta >= 0);
  }
  return [];
}

/**
 * Builds an O(1) `{ [variantLabel]: priceDelta }` map stored on `menu/{itemId}`
 * so Firestore Security Rules can verify exact variant surcharges without array loops.
 */
export function buildVariantPriceMap(variants = []) {
  const map = {};
  for (const v of normalizeVariants(variants)) {
    map[v.label] = Number(v.priceDelta.toFixed(2));
  }
  return map;
}

export function effectiveItemPrice(item, variantLabel = "") {
  const regular = Number(item?.price) || 0;
  const discount = Number(item?.discountPrice);
  const base =
    Number.isFinite(discount) && discount > 0 && discount <= regular ? discount : regular;
  const cleanVariant = String(variantLabel || "").trim();
  if (!cleanVariant || !Array.isArray(item?.variants)) return base;
  const matched = item.variants.find((v) => v.label === cleanVariant);
  return matched ? Number((base + matched.priceDelta).toFixed(2)) : base;
}

/**
 * Strictly resolves the authorized unit price and variant for checkout/POS.
 * Rejects missing variants when variants exist, fake variant labels, and
 * items whose `variants` list is not mirrored in `variantPriceMap`.
 */
export function resolveAuthoritativeItemPrice(item, variantLabel = "") {
  const cleanVariant = String(variantLabel || "").trim();
  const variants = Array.isArray(item?.variants) ? item.variants : [];
  if (variants.length === 0) {
    if (cleanVariant) {
      return {
        valid: false,
        reason: "fabricated-variant",
        error: `Item "${item?.name || item?.itemId}" does not support variants.`,
      };
    }
    return {
      valid: true,
      variantLabel: "",
      unitPrice: effectiveItemPrice(item, ""),
    };
  }

  if (!cleanVariant) {
    return {
      valid: false,
      reason: "missing-variant",
      error: `Please select a valid variant for "${item?.name || item?.itemId}".`,
    };
  }
  const matched = variants.find((v) => v.label === cleanVariant);
  if (!matched) {
    return {
      valid: false,
      reason: "invalid-variant",
      error: `Selected variant "${cleanVariant}" is invalid for "${item?.name || item?.itemId}".`,
    };
  }
  return {
    valid: true,
    variantLabel: matched.label,
    unitPrice: effectiveItemPrice(item, matched.label),
  };
}

/**
 * Normalizes a Firestore `menu` document into a unified shape used by both
 * Super Master Menu Management and the Customer Storefront + Cart.
 */
export function normalizeCatalogItem(docData) {
  const id = docData?.itemId || docData?.id || "";
  const regularPrice = Number(docData?.price) || 0;
  const rawDiscount = docData?.discountPrice;
  const discountPrice =
    rawDiscount !== null && rawDiscount !== undefined && Number(rawDiscount) > 0 && Number(rawDiscount) <= regularPrice
      ? Number(rawDiscount)
      : null;
  const foodType = FOOD_TYPES.includes(docData?.foodType) ? docData.foodType : "Vegetarian";
  const variants = normalizeVariants(docData?.variants, docData?.variantPriceMap);
  const variantPriceMap = buildVariantPriceMap(variants);
  const dietShort =
    foodType === "Non-Vegetarian" ? "Non-Veg" : foodType === "Egg" ? "Egg" : "Veg";
  const prepMins = Number(docData?.preparationTime) || 5;
  const imageURL = isSafeImageUrl(docData?.imageURL)
    ? docData.imageURL
    : "assets/images/food-cortado.jpg";

  return {
    id,
    itemId: id,
    name: String(docData?.name || "Cafe Item"),
    description: String(docData?.description || ""),
    shortDesc: String(docData?.description || ""),
    fullDesc: String(docData?.description || ""),
    categoryId: String(docData?.categoryId || ""),
    categoryName: String(docData?.categoryName || docData?.category || "Uncategorized"),
    category: String(docData?.categoryName || docData?.category || "Uncategorized"),
    imageURL,
    image: imageURL,
    alt: String(docData?.name || "CafeOrbit menu item"),
    price: effectiveItemPrice({ price: regularPrice, discountPrice }),
    regularPrice,
    discountPrice,
    variants,
    variantPriceMap,
    foodType,
    type: dietShort,
    preparationTime: prepMins,
    prepTime: `${prepMins} min`,
    isAvailable: docData?.isAvailable !== false && docData?.isArchived !== true,
    available: docData?.isAvailable !== false && docData?.isArchived !== true,
    isArchived: Boolean(docData?.isArchived),
    isFeatured: Boolean(docData?.isFeatured),
    featured: Boolean(docData?.isFeatured),
    isBestseller: Boolean(docData?.isBestseller),
    popular: Boolean(docData?.isBestseller),
    badge: docData?.isBestseller
      ? "Bestseller"
      : docData?.isFeatured
        ? "Featured"
        : "Freshly Prepared",
  };
}

/**
 * Filters and sorts menu items for Super Master management or customer browsing.
 */
export function filterAndSortMenuItems(
  items = [],
  { search = "", categoryId = "all", availability = "all", diet = "all", sort = "name-asc" } = {}
) {
  const query = String(search || "").trim().toLowerCase();
  const filtered = items.filter((raw) => {
    const item = normalizeCatalogItem(raw);
    if (categoryId !== "all" && item.categoryId !== categoryId) return false;
    if (availability === "available" && (!item.isAvailable || item.isArchived)) return false;
    if (availability === "unavailable" && (item.isAvailable || item.isArchived)) return false;
    if (availability === "archived" && !item.isArchived) return false;
    if (availability === "active-only" && !item.isAvailable) return false;

    if (diet !== "all" && item.type.toLowerCase() !== String(diet).toLowerCase()) {
      return false;
    }

    if (!query) return true;
    return [item.name, item.description, item.categoryName, item.foodType]
      .join(" ")
      .toLowerCase()
      .includes(query);
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    const priceA = effectiveItemPrice(a);
    const priceB = effectiveItemPrice(b);
    switch (sort) {
      case "name-desc":
        return String(b.name || "").localeCompare(String(a.name || ""));
      case "price-asc":
        return priceA - priceB;
      case "price-desc":
        return priceB - priceA;
      case "name-asc":
      default:
        return String(a.name || "").localeCompare(String(b.name || ""));
    }
  });
  return sorted;
}
