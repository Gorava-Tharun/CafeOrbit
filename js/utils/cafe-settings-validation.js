import { isSafeImageUrl } from "./menu-validation.js";

export const SETTINGS_DOC_ID = "default";
export const PUBLIC_SETTINGS_DOC_ID = "public";
export const CHECKOUT_SETTINGS_DOC_ID = "checkout";

export const DAYS_OF_WEEK = Object.freeze([
  { key: "monday", label: "Monday" },
  { key: "tuesday", label: "Tuesday" },
  { key: "wednesday", label: "Wednesday" },
  { key: "thursday", label: "Thursday" },
  { key: "friday", label: "Friday" },
  { key: "saturday", label: "Saturday" },
  { key: "sunday", label: "Sunday" },
]);

export const JS_DAY_INDEX_TO_KEY = Object.freeze([
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
]);

export const SUPPORTED_CURRENCIES = Object.freeze([
  { code: "INR", symbol: "₹", label: "INR (₹)" },
  { code: "USD", symbol: "$", label: "USD ($)" },
  { code: "EUR", symbol: "€", label: "EUR (€)" },
]);

export const DEFAULT_BRAND_COLORS = Object.freeze({
  primary: "#3B2418",
  secondary: "#70452D",
  accent: "#D6A354",
});

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TIME_24H_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_ISO_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

/**
 * Returns an unsaved editor template without masquerading as persisted Firestore data.
 */
export function emptyCafeSettingsTemplate() {
  const businessHours = {};
  DAYS_OF_WEEK.forEach((d) => {
    businessHours[d.key] = { open: "08:00", close: "22:00", isClosed: false };
  });

  return {
    id: SETTINGS_DOC_ID,
    hasSavedRecord: false,
    cafeName: "",
    logoURL: "",
    address: "",
    phone: "",
    email: "",
    websiteUrl: "",
    gstNumber: "",
    shortDescription: "",
    welcomeMessage: "",
    brandColors: { ...DEFAULT_BRAND_COLORS },
    businessHours,
    specialClosures: [],
    temporaryOverrides: [],
    currencyCode: "INR",
    currencySymbol: "₹",
    taxEnabled: false,
    taxName: "GST",
    taxRate: 0,
    defaultDiscountEnabled: false,
    defaultDiscountPercent: 0,
    billFooterMessage: "",
    orderingEnabled: true,
    acceptingOrders: true,
    estimatedPrepMinutes: 20,
    minOrderAmount: 0,
    orderMessage: "",
    updatedAt: null,
    updatedBy: "",
    updatedByUid: "",
  };
}

function normalizeHoursMap(rawHours = {}) {
  const out = {};
  DAYS_OF_WEEK.forEach(({ key }) => {
    const entry = rawHours?.[key] || {};
    const open = TIME_24H_REGEX.test(String(entry.open || "")) ? String(entry.open) : "08:00";
    const close = TIME_24H_REGEX.test(String(entry.close || "")) ? String(entry.close) : "22:00";
    out[key] = {
      open,
      close,
      isClosed: Boolean(entry.isClosed),
    };
  });
  return out;
}

function normalizeClosuresList(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => ({
      date: String(item?.date || "").trim(),
      reason: String(item?.reason || "").trim(),
    }))
    .filter((item) => DATE_ISO_REGEX.test(item.date));
}

function normalizeOverridesList(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => ({
      date: String(item?.date || "").trim(),
      open: TIME_24H_REGEX.test(String(item?.open || "")) ? String(item.open) : "09:00",
      close: TIME_24H_REGEX.test(String(item?.close || "")) ? String(item.close) : "20:00",
      isClosed: Boolean(item?.isClosed),
      note: String(item?.note || "").trim(),
    }))
    .filter((item) => DATE_ISO_REGEX.test(item.date));
}

export function normalizeBrandColors(rawColors = {}) {
  const primary = HEX_COLOR_REGEX.test(String(rawColors?.primary || ""))
    ? String(rawColors.primary).toUpperCase()
    : DEFAULT_BRAND_COLORS.primary;
  const secondary = HEX_COLOR_REGEX.test(String(rawColors?.secondary || ""))
    ? String(rawColors.secondary).toUpperCase()
    : DEFAULT_BRAND_COLORS.secondary;
  const accent = HEX_COLOR_REGEX.test(String(rawColors?.accent || ""))
    ? String(rawColors.accent).toUpperCase()
    : DEFAULT_BRAND_COLORS.accent;
  return { primary, secondary, accent };
}

export function normalizeCafeSettingsRecord(docData, { hasSavedRecord = true } = {}) {
  if (!docData || typeof docData !== "object") {
    return emptyCafeSettingsTemplate();
  }

  const currencyCode = String(docData.currencyCode || "INR").toUpperCase();
  const matchedCurrency =
    SUPPORTED_CURRENCIES.find((c) => c.code === currencyCode) || SUPPORTED_CURRENCIES[0];

  const legacyTax = Number(docData.taxRate ?? docData.gstRate ?? 0) || 0;
  const taxEnabled =
    typeof docData.taxEnabled === "boolean" ? docData.taxEnabled : legacyTax > 0;

  return {
    id: String(docData.id || SETTINGS_DOC_ID),
    hasSavedRecord: Boolean(hasSavedRecord),
    cafeName: String(docData.cafeName || ""),
    logoURL: isSafeImageUrl(docData.logoURL) ? String(docData.logoURL) : "",
    address: String(docData.address || ""),
    phone: String(docData.phone || ""),
    email: String(docData.email || ""),
    websiteUrl: String(docData.websiteUrl || ""),
    gstNumber: String(docData.gstNumber || ""),
    shortDescription: String(docData.shortDescription || ""),
    welcomeMessage: String(docData.welcomeMessage || ""),
    brandColors: normalizeBrandColors(docData.brandColors),
    businessHours: normalizeHoursMap(docData.businessHours),
    specialClosures: normalizeClosuresList(docData.specialClosures),
    temporaryOverrides: normalizeOverridesList(docData.temporaryOverrides),
    currencyCode: matchedCurrency.code,
    currencySymbol: String(docData.currencySymbol || matchedCurrency.symbol),
    taxEnabled,
    taxName: String(docData.taxName || "GST"),
    taxRate: Math.max(0, Math.min(100, Number(legacyTax.toFixed(2)))),
    defaultDiscountEnabled: Boolean(docData.defaultDiscountEnabled),
    defaultDiscountPercent: Math.max(
      0,
      Math.min(100, Number((Number(docData.defaultDiscountPercent) || 0).toFixed(2)))
    ),
    billFooterMessage: String(docData.billFooterMessage || ""),
    orderingEnabled: docData.orderingEnabled !== false,
    acceptingOrders: docData.acceptingOrders !== false,
    estimatedPrepMinutes: Math.max(1, Math.round(Number(docData.estimatedPrepMinutes) || 20)),
    minOrderAmount: Math.max(0, Number((Number(docData.minOrderAmount) || 0).toFixed(2))),
    orderMessage: String(docData.orderMessage || ""),
    updatedAt: docData.updatedAt || null,
    updatedBy: String(docData.updatedBy || ""),
    updatedByUid: String(docData.updatedByUid || ""),
  };
}

/**
 * Picks the authoritative owner settings record (`default`), ignoring `public`
 * projection when both documents live inside `cafeSettings`.
 */
export function pickAuthoritativeCafeSettings(items = []) {
  if (!Array.isArray(items) || items.length === 0) {
    return emptyCafeSettingsTemplate();
  }
  const preferred =
    items.find((d) => d.id === SETTINGS_DOC_ID) ||
    items.find((d) => d.id !== PUBLIC_SETTINGS_DOC_ID) ||
    items[0];
  if (!preferred || preferred.id === PUBLIC_SETTINGS_DOC_ID) {
    return emptyCafeSettingsTemplate();
  }
  return normalizeCafeSettingsRecord(preferred, { hasSavedRecord: true });
}

/**
 * Strips internal tax/admin metadata before publishing safe display fields
 * to `cafeSettings/public` for storefront and customer order guards.
 */
export function extractPublicDisplaySettings(settings) {
  const s = normalizeCafeSettingsRecord(settings, { hasSavedRecord: true });
  return {
    cafeName: s.cafeName,
    logoURL: s.logoURL,
    address: s.address,
    phone: s.phone,
    email: s.email,
    websiteUrl: s.websiteUrl,
    shortDescription: s.shortDescription,
    welcomeMessage: s.welcomeMessage,
    brandColors: { ...s.brandColors },
    businessHours: s.businessHours,
    specialClosures: s.specialClosures,
    temporaryOverrides: s.temporaryOverrides,
    currencyCode: s.currencyCode,
    currencySymbol: s.currencySymbol,
    orderingEnabled: s.orderingEnabled,
    acceptingOrders: s.acceptingOrders,
    estimatedPrepMinutes: s.estimatedPrepMinutes,
    minOrderAmount: s.minOrderAmount,
    orderMessage: s.orderMessage,
    hasSavedRecord: true,
  };
}

/**
 * Extracts non-sensitive checkout pricing rates (`taxEnabled`, `taxRate`,
 * `defaultDiscountEnabled`, `defaultDiscountPercent`) into `cafeSettings/checkout`
 * for signed-in customers without leaking GSTIN/contact info or taxRate into `public`.
 */
export function extractCustomerCheckoutPricing(settings) {
  const s = normalizeCafeSettingsRecord(settings, { hasSavedRecord: true });
  return {
    currencyCode: s.currencyCode,
    currencySymbol: s.currencySymbol,
    taxEnabled: s.taxEnabled,
    taxName: s.taxName,
    taxRate: s.taxRate,
    defaultDiscountEnabled: s.defaultDiscountEnabled,
    defaultDiscountPercent: s.defaultDiscountPercent,
    hasSavedRecord: true,
  };
}

function isSafeWebsiteUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return true;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function parseMinutes(hhmm) {
  const m = TIME_24H_REGEX.exec(String(hhmm || ""));
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function formatTime12Hour(hhmm) {
  const mins = parseMinutes(hhmm);
  if (mins < 0) return String(hhmm || "—");
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const suffix = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

export function validateCafeSettingsDraft(input) {
  const errors = {};

  const cafeName = String(input?.cafeName || "").trim();
  if (cafeName.length < 2) {
    errors.cafeName = "Cafe name is required (at least 2 characters).";
  }

  const logoURL = String(input?.logoURL || "").trim();
  if (logoURL && !isSafeImageUrl(logoURL)) {
    errors.logoURL = "Cafe logo URL must be a valid HTTPS or relative image path.";
  }

  const address = String(input?.address || "").trim();
  const phone = String(input?.phone || "").trim();
  const email = String(input?.email || "").trim();
  if (email && !EMAIL_REGEX.test(email)) {
    errors.email = "Enter a valid contact email address.";
  }

  const websiteUrl = String(input?.websiteUrl || "").trim();
  if (websiteUrl && !isSafeWebsiteUrl(websiteUrl)) {
    errors.websiteUrl = "Website URL must start with https:// or http://.";
  }

  const gstNumber = String(input?.gstNumber || "").trim().toUpperCase();
  const shortDescription = String(input?.shortDescription || "").trim();
  const welcomeMessage = String(input?.welcomeMessage || "").trim();
  const billFooterMessage = String(input?.billFooterMessage || "").trim();
  const orderMessage = String(input?.orderMessage || "").trim();

  // Brand colors
  const primaryColor = String(input?.brandColors?.primary || DEFAULT_BRAND_COLORS.primary).trim();
  const secondaryColor = String(input?.brandColors?.secondary || DEFAULT_BRAND_COLORS.secondary).trim();
  const accentColor = String(input?.brandColors?.accent || DEFAULT_BRAND_COLORS.accent).trim();
  if (
    !HEX_COLOR_REGEX.test(primaryColor) ||
    !HEX_COLOR_REGEX.test(secondaryColor) ||
    !HEX_COLOR_REGEX.test(accentColor)
  ) {
    errors.brandColors = "Brand colors must be valid 6-digit hex codes (e.g. #3B2418).";
  }

  // Weekly hours
  const businessHours = {};
  DAYS_OF_WEEK.forEach(({ key, label }) => {
    const rawDay = input?.businessHours?.[key] || {};
    const isClosed = Boolean(rawDay.isClosed);
    const open = String(rawDay.open || "08:00").trim();
    const close = String(rawDay.close || "22:00").trim();

    if (!isClosed) {
      const openM = parseMinutes(open);
      const closeM = parseMinutes(close);
      if (openM < 0 || closeM < 0) {
        errors[`hours_${key}`] = `${label} requires valid HH:MM open and close times.`;
      } else if (closeM <= openM) {
        errors[`hours_${key}`] = `${label} closing time must be later than opening time.`;
      }
    }
    businessHours[key] = { open, close, isClosed };
  });

  // Special holiday closures
  const specialClosures = [];
  const rawClosures = Array.isArray(input?.specialClosures) ? input.specialClosures : [];
  rawClosures.forEach((entry, idx) => {
    const date = String(entry?.date || "").trim();
    const reason = String(entry?.reason || "").trim();
    if (!DATE_ISO_REGEX.test(date)) {
      errors[`closure_${idx}`] = `Holiday closure #${idx + 1} requires a valid YYYY-MM-DD date.`;
    } else {
      specialClosures.push({ date, reason: reason || "Holiday Closure" });
    }
  });

  // Temporary overrides
  const temporaryOverrides = [];
  const rawOverrides = Array.isArray(input?.temporaryOverrides) ? input.temporaryOverrides : [];
  rawOverrides.forEach((entry, idx) => {
    const date = String(entry?.date || "").trim();
    const isClosed = Boolean(entry?.isClosed);
    const open = String(entry?.open || "09:00").trim();
    const close = String(entry?.close || "20:00").trim();
    const note = String(entry?.note || "").trim();

    if (!DATE_ISO_REGEX.test(date)) {
      errors[`override_${idx}`] = `Temporary hour change #${idx + 1} requires a valid YYYY-MM-DD date.`;
    } else if (!isClosed && (parseMinutes(open) < 0 || parseMinutes(close) <= parseMinutes(open))) {
      errors[`override_${idx}`] = `Temporary hour change on ${date} must have close > open time.`;
    } else {
      temporaryOverrides.push({ date, open, close, isClosed, note });
    }
  });

  // Currency, Tax & Discount
  const currencyCode = String(input?.currencyCode || "INR").trim().toUpperCase();
  const currencyMeta =
    SUPPORTED_CURRENCIES.find((c) => c.code === currencyCode) || SUPPORTED_CURRENCIES[0];

  const taxEnabled = Boolean(input?.taxEnabled);
  const taxName = String(input?.taxName || "GST").trim();
  const taxRate = Number(input?.taxRate ?? 0);
  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
    errors.taxRate = "Tax percentage must be between 0 and 100.";
  }
  if (taxEnabled && taxName.length < 1) {
    errors.taxName = "Tax name (e.g., GST, VAT) is required when tax is enabled.";
  }

  const defaultDiscountEnabled = Boolean(input?.defaultDiscountEnabled);
  const defaultDiscountPercent = Number(input?.defaultDiscountPercent ?? 0);
  if (
    !Number.isFinite(defaultDiscountPercent) ||
    defaultDiscountPercent < 0 ||
    defaultDiscountPercent > 100
  ) {
    errors.defaultDiscountPercent = "Default discount percentage must be between 0 and 100.";
  }

  // Order Settings
  const orderingEnabled = Boolean(input?.orderingEnabled);
  const acceptingOrders = Boolean(input?.acceptingOrders);
  const estimatedPrepMinutes = Number(input?.estimatedPrepMinutes ?? 20);
  if (!Number.isInteger(estimatedPrepMinutes) || estimatedPrepMinutes < 1 || estimatedPrepMinutes > 240) {
    errors.estimatedPrepMinutes = "Estimated preparation time must be 1 to 240 minutes.";
  }

  const minOrderAmount = Number(input?.minOrderAmount ?? 0);
  if (!Number.isFinite(minOrderAmount) || minOrderAmount < 0) {
    errors.minOrderAmount = "Minimum order amount cannot be negative.";
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    sanitized: {
      cafeName,
      logoURL,
      address,
      phone,
      email,
      websiteUrl,
      gstNumber,
      shortDescription,
      welcomeMessage,
      brandColors: {
        primary: primaryColor.toUpperCase(),
        secondary: secondaryColor.toUpperCase(),
        accent: accentColor.toUpperCase(),
      },
      businessHours,
      specialClosures,
      temporaryOverrides,
      currencyCode: currencyMeta.code,
      currencySymbol: currencyMeta.symbol,
      taxEnabled,
      taxName: taxName || "GST",
      taxRate: Number((Number.isFinite(taxRate) ? taxRate : 0).toFixed(2)),
      defaultDiscountEnabled,
      defaultDiscountPercent: Number(
        (Number.isFinite(defaultDiscountPercent) ? defaultDiscountPercent : 0).toFixed(2)
      ),
      billFooterMessage,
      orderingEnabled,
      acceptingOrders,
      estimatedPrepMinutes: Number.isInteger(estimatedPrepMinutes) ? estimatedPrepMinutes : 20,
      minOrderAmount: Number((Number.isFinite(minOrderAmount) ? minOrderAmount : 0).toFixed(2)),
      orderMessage,
    },
  };
}

export function getLocalIsoDate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

/**
 * Computes live open/closed status strictly from saved Firestore schedule,
 * temporary hour overrides, special holiday closures, and local wall-clock time.
 */
export function computeCurrentOpeningStatus(settings, now = new Date()) {
  const s = normalizeCafeSettingsRecord(settings, {
    hasSavedRecord: Boolean(settings?.hasSavedRecord),
  });
  if (!s.hasSavedRecord) {
    return {
      source: "unconfigured",
      isOpen: null,
      statusLabel: "Hours Not Published",
      todayHoursText: "Schedule pending Super Master configuration",
      detail: "",
    };
  }

  const todayIso = getLocalIsoDate(now);
  const nowMins = now.getHours() * 60 + now.getMinutes();

  const closure = s.specialClosures.find((c) => c.date === todayIso);
  if (closure) {
    return {
      source: "holiday",
      isOpen: false,
      statusLabel: "Closed Today",
      todayHoursText: `Holiday Closure · ${closure.reason}`,
      detail: closure.reason,
    };
  }

  const override = s.temporaryOverrides.find((o) => o.date === todayIso);
  if (override) {
    if (override.isClosed) {
      return {
        source: "override",
        isOpen: false,
        statusLabel: "Closed Today",
        todayHoursText: override.note ? `Temporary Closure · ${override.note}` : "Temporarily Closed Today",
        detail: override.note,
      };
    }
    const openM = parseMinutes(override.open);
    const closeM = parseMinutes(override.close);
    const isOpen = nowMins >= openM && nowMins < closeM;
    return {
      source: "override",
      isOpen,
      statusLabel: isOpen ? "Open Now" : "Closed Now",
      todayHoursText: `Special Hours Today: ${formatTime12Hour(override.open)} – ${formatTime12Hour(override.close)}`,
      detail: override.note || "",
    };
  }

  const dayKey = JS_DAY_INDEX_TO_KEY[now.getDay()] || "monday";
  const dayHours = s.businessHours[dayKey];
  if (!dayHours || dayHours.isClosed) {
    return {
      source: "schedule",
      isOpen: false,
      statusLabel: "Closed Today",
      todayHoursText: "Closed on this weekday",
      detail: "",
    };
  }

  const openM = parseMinutes(dayHours.open);
  const closeM = parseMinutes(dayHours.close);
  const isOpen = nowMins >= openM && nowMins < closeM;
  return {
    source: "schedule",
    isOpen,
    statusLabel: isOpen ? "Open Now" : "Closed Now",
    todayHoursText: `Today • ${formatTime12Hour(dayHours.open)} – ${formatTime12Hour(dayHours.close)}`,
    detail: "",
  };
}

/**
 * Evaluates whether customer order placement is currently permitted by saved
 * Cafe Settings (`orderingEnabled`, `acceptingOrders`, `minOrderAmount`).
 */
export function evaluateCustomerOrderingAvailability(settings, subtotal = 0, now = new Date()) {
  if (!settings?.hasSavedRecord) {
    return { canOrder: true, reasonCode: "no-saved-settings", message: "" };
  }

  if (settings.orderingEnabled === false) {
    return {
      canOrder: false,
      reasonCode: "ordering-disabled",
      message: settings.orderMessage || "Customer ordering is currently disabled by the cafe owner.",
    };
  }

  if (settings.acceptingOrders === false) {
    return {
      canOrder: false,
      reasonCode: "not-accepting-orders",
      message: settings.orderMessage || "The cafe is temporarily paused from accepting new orders.",
    };
  }

  const opening = computeCurrentOpeningStatus(settings, now);
  if (opening.source !== "unconfigured" && opening.isOpen === false) {
    return {
      canOrder: false,
      reasonCode: "cafe-closed",
      message: `${opening.statusLabel} (${opening.todayHoursText}). Orders are accepted during open cafe hours.`,
    };
  }

  const minAmt = Math.max(0, Number(settings.minOrderAmount) || 0);
  const sym = settings.currencySymbol || "₹";
  if (minAmt > 0 && Number(subtotal) < minAmt) {
    return {
      canOrder: false,
      reasonCode: "below-min-order",
      message: `Minimum order amount is ${sym}${minAmt}. Add ${sym}${(minAmt - Number(subtotal)).toFixed(0)} more to place an order.`,
    };
  }

  return {
    canOrder: true,
    reasonCode: "open",
    message: settings.orderMessage || "",
  };
}
