import { subscribeToPublicDisplaySettings } from "../services/cafe-settings-service.js";
import {
  DEFAULT_BRAND_COLORS,
  computeCurrentOpeningStatus,
  evaluateCustomerOrderingAvailability,
  formatTime12Hour,
} from "../utils/cafe-settings-validation.js";
import { isSafeImageUrl } from "../utils/menu-validation.js";

function applyBrandColors(brandColors) {
  const root = document.documentElement;
  if (!root || !brandColors) return;
  const { primary, secondary, accent } = brandColors;
  if (primary && primary !== DEFAULT_BRAND_COLORS.primary) {
    root.style.setProperty("--color-coffee-dark", primary);
    root.style.setProperty("--brand-primary-light", primary);
  }
  if (secondary && secondary !== DEFAULT_BRAND_COLORS.secondary) {
    root.style.setProperty("--color-brown-warm", secondary);
    root.style.setProperty("--brand-primary-hover-light", secondary);
    root.style.setProperty("--brand-secondary-light", secondary);
  }
  if (accent && accent !== DEFAULT_BRAND_COLORS.accent) {
    root.style.setProperty("--color-gold", accent);
    root.style.setProperty("--brand-gold-light", accent);
  }
}

function buildWeeklyHoursTooltip(businessHours = {}) {
  const order = [
    ["monday", "Mon"],
    ["tuesday", "Tue"],
    ["wednesday", "Wed"],
    ["thursday", "Thu"],
    ["friday", "Fri"],
    ["saturday", "Sat"],
    ["sunday", "Sun"],
  ];
  return order
    .map(([k, abbr]) => {
      const h = businessHours[k];
      if (!h) return "";
      return h.isClosed ? `${abbr}: Closed` : `${abbr}: ${formatTime12Hour(h.open)}–${formatTime12Hour(h.close)}`;
    })
    .filter(Boolean)
    .join(" | ");
}

/**
 * Applies public-safe `cafeSettings/public` updates to the customer storefront
 * without fabricating unconfigured settings or mutating unrelated theme CSS.
 */
export function applyStorefrontSettings(settings, cartManager = null) {
  cartManager?.setCafeSettings?.(settings);

  const openBadgeEl = document.getElementById("storefront-open-badge");
  const heroHoursTitleEl = document.getElementById("storefront-hero-hours");
  const heroHoursSubEl = document.getElementById("storefront-hero-sub");
  const contactHoursEl = document.getElementById("storefront-hours");

  if (!settings?.hasSavedRecord) {
    if (openBadgeEl) {
      openBadgeEl.textContent = "Hours Unconfigured";
      openBadgeEl.className = "badge badge-neutral";
    }
    if (heroHoursTitleEl) {
      heroHoursTitleEl.textContent = "Cafe Schedule Pending Setup";
    }
    if (contactHoursEl) {
      contactHoursEl.textContent = "Cafe hours pending owner publication";
    }
    return;
  }

  // 1. Cafe Display Name & Title
  if (settings.cafeName) {
    document.title = `${settings.cafeName} – Smart Cafe Management System`;
    document.querySelectorAll("[data-cafe-name]").forEach((el) => {
      el.textContent = settings.cafeName;
    });
    const footerCopy = document.getElementById("storefront-footer-copy");
    if (footerCopy) {
      footerCopy.textContent = `© 2026 ${settings.cafeName}.`;
    }
  }

  // 2. Cafe Logo (if safe image URL provided)
  if (settings.logoURL && isSafeImageUrl(settings.logoURL)) {
    document.querySelectorAll("[data-cafe-logo-wrap]").forEach((wrap) => {
      const svgMark = wrap.querySelector("svg.logo-mark");
      let img = wrap.querySelector("img[data-cafe-logo-img]");
      if (!img) {
        img = document.createElement("img");
        img.dataset.cafeLogoImg = "true";
        img.width = 28;
        img.height = 28;
        img.style.borderRadius = "var(--radius-sm)";
        img.style.objectFit = "cover";
        wrap.prepend(img);
      }
      img.src = settings.logoURL;
      img.alt = `${settings.cafeName || "CafeOrbit"} logo`;
      img.hidden = false;
      if (svgMark) svgMark.style.display = "none";
    });
  }

  // 3. Appearance & Branding (welcome headline & optional brand palette tokens)
  const headingEl = document.getElementById("main-heading");
  if (headingEl && settings.welcomeMessage) {
    headingEl.textContent = settings.welcomeMessage;
  }
  const heroLeadEl = document.getElementById("storefront-short-desc");
  if (heroLeadEl && settings.shortDescription) {
    heroLeadEl.textContent = settings.shortDescription;
  }
  applyBrandColors(settings.brandColors);

  // 4. Current Local Opening Status & Schedule
  const now = new Date();
  const status = computeCurrentOpeningStatus(settings, now);
  const orderingAvail = evaluateCustomerOrderingAvailability(settings, 0, now);

  if (openBadgeEl) {
    openBadgeEl.textContent = status.statusLabel;
    openBadgeEl.className = `badge ${status.isOpen ? "badge-success" : "badge-error"}`;
  }
  if (heroHoursTitleEl) {
    heroHoursTitleEl.textContent = `${status.statusLabel} • ${status.todayHoursText}`;
  }
  if (heroHoursSubEl) {
    const prepInfo = `Est. Prep ~${settings.estimatedPrepMinutes}m`;
    const minInfo =
      settings.minOrderAmount > 0 ? ` · Min Order ${settings.currencySymbol}${settings.minOrderAmount}` : "";
    const msgInfo =
      !orderingAvail.canOrder && orderingAvail.message
        ? orderingAvail.message
        : settings.orderMessage || `${prepInfo}${minInfo}`;
    heroHoursSubEl.textContent = msgInfo;
  }
  if (contactHoursEl) {
    contactHoursEl.textContent = `${status.todayHoursText} (${status.statusLabel})`;
    contactHoursEl.title = buildWeeklyHoursTooltip(settings.businessHours);
  }

  // 5. Profile Contact Details
  const contactTitleEl = document.getElementById("storefront-contact-title");
  if (contactTitleEl && settings.cafeName) contactTitleEl.textContent = settings.cafeName;

  const addressEl = document.getElementById("storefront-address");
  if (addressEl && settings.address) addressEl.textContent = settings.address;

  const phoneEl = document.getElementById("storefront-phone");
  if (phoneEl && settings.phone) phoneEl.textContent = settings.phone;

  const emailEl = document.getElementById("storefront-email");
  if (emailEl && settings.email) emailEl.textContent = settings.email;

  const websiteRowEl = document.getElementById("storefront-website-row");
  const websiteLinkEl = document.getElementById("storefront-website-link");
  if (websiteRowEl && websiteLinkEl) {
    if (settings.websiteUrl) {
      websiteRowEl.hidden = false;
      websiteLinkEl.href = settings.websiteUrl;
      websiteLinkEl.textContent = settings.websiteUrl;
    } else {
      websiteRowEl.hidden = true;
    }
  }
}

export async function initStorefrontSettings(cartManager = null) {
  await subscribeToPublicDisplaySettings((settings) => {
    applyStorefrontSettings(settings, cartManager);
  });
}
