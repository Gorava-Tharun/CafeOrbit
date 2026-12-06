import {
  DAYS_OF_WEEK,
  DEFAULT_BRAND_COLORS,
  SUPPORTED_CURRENCIES,
  computeCurrentOpeningStatus,
  pickAuthoritativeCafeSettings,
  validateCafeSettingsDraft,
} from "../utils/cafe-settings-validation.js";
import { isSafeImageUrl } from "../utils/menu-validation.js";
import {
  saveCafeSettingsRecord,
  uploadCafeLogoFile,
} from "../services/cafe-settings-service.js";
import { describeFirestoreError } from "../services/super-master-service.js";
import { toDateSafe } from "../utils/super-master-analytics.js";
import { showToast } from "./toast.js";

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

function formatDateTime(value) {
  const d = toDateSafe(value);
  if (!d) return "Not saved yet";
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function cloneSettings(s) {
  return JSON.parse(JSON.stringify(s));
}

function summarizeImportantChanges(saved, next) {
  const notes = [];
  if ((saved.cafeName || "") !== (next.cafeName || "")) {
    notes.push(`Cafe Name: "${saved.cafeName || "Unset"}" → "${next.cafeName}"`);
  }
  if (
    saved.taxEnabled !== next.taxEnabled ||
    Number(saved.taxRate) !== Number(next.taxRate) ||
    saved.taxName !== next.taxName ||
    saved.currencyCode !== next.currencyCode
  ) {
    notes.push(
      `Billing & Tax: ${next.currencyCode} (${next.currencySymbol}), ${
        next.taxEnabled ? `${next.taxName} ${next.taxRate}%` : "Tax disabled"
      } (applies to future bills only)`
    );
  }
  if (
    saved.defaultDiscountEnabled !== next.defaultDiscountEnabled ||
    Number(saved.defaultDiscountPercent) !== Number(next.defaultDiscountPercent)
  ) {
    notes.push(
      `Default Discount: ${
        next.defaultDiscountEnabled ? `${next.defaultDiscountPercent}% enabled` : "Disabled"
      }`
    );
  }
  if (
    saved.orderingEnabled !== next.orderingEnabled ||
    saved.acceptingOrders !== next.acceptingOrders ||
    Number(saved.minOrderAmount) !== Number(next.minOrderAmount)
  ) {
    notes.push(
      `Order Controls: Ordering ${next.orderingEnabled ? "Enabled" : "Disabled"}, Accepting ${
        next.acceptingOrders ? "Yes" : "Paused"
      }, Min Order ${next.currencySymbol}${next.minOrderAmount}`
    );
  }
  if (
    JSON.stringify(saved.businessHours) !== JSON.stringify(next.businessHours) ||
    JSON.stringify(saved.specialClosures) !== JSON.stringify(next.specialClosures) ||
    JSON.stringify(saved.temporaryOverrides) !== JSON.stringify(next.temporaryOverrides)
  ) {
    notes.push("Business Hours / Closures / Overrides updated on customer storefront");
  }
  if (
    JSON.stringify(saved.brandColors) !== JSON.stringify(next.brandColors) ||
    (saved.logoURL || "") !== (next.logoURL || "") ||
    (saved.welcomeMessage || "") !== (next.welcomeMessage || "")
  ) {
    notes.push("Branding, Logo, or Customer Welcome Message updated");
  }
  if (notes.length === 0) {
    notes.push("Profile, contact details, or descriptive copy updated.");
  }
  return notes;
}

function ensureConfirmSettingsDialog() {
  let dialog = document.getElementById("sm-settings-confirm-dialog");
  if (dialog) return dialog;

  dialog = document.createElement("dialog");
  dialog.id = "sm-settings-confirm-dialog";
  dialog.className = "orbit-dialog";
  dialog.setAttribute("aria-labelledby", "sm-settings-confirm-title");
  dialog.style.maxInlineSize = "34rem";

  const header = createEl("div", "dialog-header");
  const title = createEl("h2", "", "Confirm Cafe Settings Update");
  title.id = "sm-settings-confirm-title";
  const closeX = createEl("button", "dialog-close", "×");
  closeX.type = "button";
  closeX.setAttribute("aria-label", "Cancel confirmation");
  header.append(title, closeX);

  const summaryBody = createEl("div");
  summaryBody.id = "sm-settings-confirm-body";
  summaryBody.style.display = "grid";
  summaryBody.style.gap = "var(--space-2)";
  summaryBody.style.marginBlock = "var(--space-3)";

  const actions = createEl("div", "dialog-actions");
  const cancelBtn = createEl("button", "btn btn-ghost btn-sm", "Review Changes");
  cancelBtn.type = "button";
  const confirmBtn = createEl("button", "btn btn-primary btn-sm", "Confirm & Save Settings");
  confirmBtn.type = "button";
  confirmBtn.id = "sm-settings-confirm-submit";

  actions.append(cancelBtn, confirmBtn);
  dialog.append(header, summaryBody, actions);
  document.body.append(dialog);

  closeX.addEventListener("click", () => dialog.close());
  cancelBtn.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close();
  });

  return dialog;
}

function buildField(labelText, controlEl, { hint = "" } = {}) {
  const wrap = createEl("div", "field-group");
  const label = createEl("label", "field-label", labelText);
  if (controlEl.id) label.setAttribute("for", controlEl.id);
  wrap.append(label, controlEl);
  if (hint) wrap.append(createEl("span", "hint", hint));
  return wrap;
}

/**
 * Renders the Step 18 Cafe Settings Management UI (`#sm-view-cafe-settings`).
 */
export function renderCafeSettingsModule(
  container,
  { snapshot, loading, session, onRefresh } = {}
) {
  if (!container) return;

  const col = snapshot?.collections?.cafeSettings;
  const savedSettings = pickAuthoritativeCafeSettings(col?.ok ? col.items : []);
  const savedSignature = JSON.stringify({
    ...savedSettings,
    updatedAt: null,
  });

  let state = container._smCafeSettingsState;
  if (!state || state.lastSavedSignature !== savedSignature) {
    state = {
      lastSavedSignature: savedSignature,
      saved: savedSettings,
      draft: cloneSettings(savedSettings),
      dirty: false,
      saving: false,
      uploadingLogo: false,
      errorMsg: "",
    };
    container._smCafeSettingsState = state;
  }

  const rerender = () => renderForm();

  const markDirty = () => {
    state.dirty = true;
    state.errorMsg = "";
    const statusPill = document.getElementById("sm-settings-dirty-pill");
    if (statusPill) {
      statusPill.textContent = "Unsaved Changes";
      statusPill.className = "badge badge-warning";
    }
    const cancelBtn = document.getElementById("sm-settings-cancel-btn");
    if (cancelBtn) cancelBtn.disabled = false;
  };

  const renderForm = () => {
    if (loading) {
      container.replaceChildren(
        createEl("div", "card", "Loading saved Cafe Settings from Cloud Firestore...")
      );
      return;
    }

    if (col && !col.ok) {
      const errCard = createEl("section", "card");
      errCard.style.display = "grid";
      errCard.style.gap = "var(--space-2)";
      errCard.append(
        createEl("h2", "", "Cafe Settings Unavailable"),
        createEl("p", "hint", col.error?.message || describeFirestoreError(col.error))
      );
      container.replaceChildren(errCard);
      return;
    }

    const d = state.draft;

    // 1. Header Bar with Firestore audit info (Never presents unsaved defaults as saved DB data)
    const headerBar = createEl("div", "sm-section-bar");
    const headerLeft = createEl("div");
    headerLeft.append(
      createEl(
        "span",
        `badge ${state.saved.hasSavedRecord ? "badge-success" : "badge-gold"}`,
        state.saved.hasSavedRecord
          ? "Saved in Cloud Firestore (cafeSettings/default)"
          : "Unsaved Setup Template — No Saved Firestore Record Yet"
      ),
      createEl(
        "p",
        "hint",
        state.saved.hasSavedRecord
          ? `Last updated: ${formatDateTime(state.saved.updatedAt)} · Updated by: ${state.saved.updatedBy || "Super Master"}`
          : "Configure your cafe profile, business hours, tax rules, ordering controls, and branding, then click Save Changes."
      )
    );

    const headerRight = createEl("div", "sm-emp-actions");
    const dirtyPill = createEl(
      "span",
      `badge ${state.dirty ? "badge-warning" : "badge-neutral"}`,
      state.dirty ? "Unsaved Changes" : "Synced"
    );
    dirtyPill.id = "sm-settings-dirty-pill";

    const refreshBtn = createEl("button", "btn btn-secondary btn-sm", "Reload From Firestore");
    refreshBtn.type = "button";
    refreshBtn.addEventListener("click", async () => {
      container._smCafeSettingsState = null;
      await onRefresh?.(true);
    });
    headerRight.append(dirtyPill, refreshBtn);
    headerBar.append(headerLeft, headerRight);

    const banner = createEl("div", "form-banner");
    banner.id = "sm-cafe-settings-banner";
    banner.setAttribute("role", "alert");
    if (state.errorMsg) {
      banner.hidden = false;
      banner.dataset.state = "error";
      banner.textContent = state.errorMsg;
    } else {
      banner.hidden = true;
    }

    const form = createEl("form");
    form.id = "sm-cafe-settings-form";
    form.noValidate = true;
    form.style.display = "grid";
    form.style.gap = "var(--space-4)";

    // --- SECTION 1: CAFE PROFILE SETTINGS ---
    const profileCard = createEl("section", "card");
    profileCard.style.display = "grid";
    profileCard.style.gap = "var(--space-3)";
    profileCard.append(createEl("h2", "", "1. Cafe Profile Settings"));

    const pGrid = createEl("div", "form-grid-2");

    const nameInput = createEl("input", "input-control");
    nameInput.id = "cfg-cafe-name";
    nameInput.type = "text";
    nameInput.required = true;
    nameInput.value = d.cafeName;
    nameInput.placeholder = "e.g., CafeOrbit Roastery & Lounge";
    nameInput.addEventListener("input", () => {
      d.cafeName = nameInput.value;
      markDirty();
    });

    const phoneInput = createEl("input", "input-control");
    phoneInput.id = "cfg-cafe-phone";
    phoneInput.type = "tel";
    phoneInput.value = d.phone;
    phoneInput.placeholder = "+91 98765 43210";
    phoneInput.addEventListener("input", () => {
      d.phone = phoneInput.value;
      markDirty();
    });

    const emailInput = createEl("input", "input-control");
    emailInput.id = "cfg-cafe-email";
    emailInput.type = "email";
    emailInput.value = d.email;
    emailInput.placeholder = "hello@cafeorbit.com";
    emailInput.addEventListener("input", () => {
      d.email = emailInput.value;
      markDirty();
    });

    const websiteInput = createEl("input", "input-control");
    websiteInput.id = "cfg-cafe-website";
    websiteInput.type = "url";
    websiteInput.value = d.websiteUrl;
    websiteInput.placeholder = "https://cafeorbit.example (optional)";
    websiteInput.addEventListener("input", () => {
      d.websiteUrl = websiteInput.value;
      markDirty();
    });

    const gstInput = createEl("input", "input-control");
    gstInput.id = "cfg-cafe-gst";
    gstInput.type = "text";
    gstInput.value = d.gstNumber;
    gstInput.placeholder = "Optional GSTIN (e.g., 29ABCDE1234F1Z5)";
    gstInput.addEventListener("input", () => {
      d.gstNumber = gstInput.value.toUpperCase();
      markDirty();
    });

    const logoInput = createEl("input", "input-control");
    logoInput.id = "cfg-cafe-logo-url";
    logoInput.type = "url";
    logoInput.value = d.logoURL;
    logoInput.placeholder = "https://... or upload logo below";
    logoInput.addEventListener("input", () => {
      d.logoURL = logoInput.value;
      markDirty();
      const prev = document.getElementById("cfg-logo-preview");
      if (prev) {
        if (isSafeImageUrl(d.logoURL)) {
          prev.src = d.logoURL;
          prev.hidden = false;
        } else {
          prev.hidden = true;
        }
      }
    });

    pGrid.append(
      buildField("Cafe Name *", nameInput),
      buildField("Contact Phone Number", phoneInput),
      buildField("Contact Email", emailInput),
      buildField("Website URL (Optional)", websiteInput),
      buildField("GST Number (Optional)", gstInput),
      buildField("Cafe Logo URL", logoInput)
    );

    const logoRow = createEl("div");
    logoRow.style.display = "flex";
    logoRow.style.flexWrap = "wrap";
    logoRow.style.alignItems = "center";
    logoRow.style.gap = "var(--space-3)";

    const logoPreview = document.createElement("img");
    logoPreview.id = "cfg-logo-preview";
    logoPreview.width = 56;
    logoPreview.height = 56;
    logoPreview.alt = "Cafe logo preview";
    logoPreview.style.borderRadius = "var(--radius-md)";
    logoPreview.style.objectFit = "cover";
    if (d.logoURL && isSafeImageUrl(d.logoURL)) {
      logoPreview.src = d.logoURL;
    } else {
      logoPreview.hidden = true;
    }

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "image/jpeg,image/png,image/webp";
    fileInput.id = "cfg-cafe-logo-file";
    fileInput.hidden = true;

    const uploadLogoBtn = createEl(
      "button",
      "btn btn-secondary btn-sm",
      state.uploadingLogo ? "Uploading Logo..." : "Upload Logo (JPG/PNG/WebP)"
    );
    uploadLogoBtn.type = "button";
    uploadLogoBtn.disabled = state.uploadingLogo;
    uploadLogoBtn.addEventListener("click", () => fileInput.click());

    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      state.uploadingLogo = true;
      rerender();
      try {
        const res = await uploadCafeLogoFile(file);
        d.logoURL = res.downloadURL;
        state.dirty = true;
        showToast({
          title: "Logo Uploaded",
          message: "Logo saved to Firebase Storage. Click Save Changes to publish.",
          variant: "success",
        });
      } catch (err) {
        showToast({
          title: "Logo Upload Failed",
          message: err?.message || "Could not upload logo.",
          variant: "error",
        });
      } finally {
        state.uploadingLogo = false;
        rerender();
      }
    });

    logoRow.append(logoPreview, fileInput, uploadLogoBtn);

    const addressInput = createEl("textarea", "textarea-control");
    addressInput.id = "cfg-cafe-address";
    addressInput.rows = 2;
    addressInput.value = d.address;
    addressInput.placeholder = "Full cafe street address (displayed on printable bills & storefront)";
    addressInput.addEventListener("input", () => {
      d.address = addressInput.value;
      markDirty();
    });

    const descInput = createEl("textarea", "textarea-control");
    descInput.id = "cfg-cafe-desc";
    descInput.rows = 2;
    descInput.value = d.shortDescription;
    descInput.placeholder = "Short description displayed on customer storefront & footer";
    descInput.addEventListener("input", () => {
      d.shortDescription = descInput.value;
      markDirty();
    });

    profileCard.append(
      pGrid,
      logoRow,
      buildField("Cafe Address", addressInput),
      buildField("Short Cafe Description", descInput)
    );

    // --- SECTION 2: BUSINESS HOURS, HOLIDAY CLOSURES & OVERRIDES ---
    const hoursCard = createEl("section", "card");
    hoursCard.style.display = "grid";
    hoursCard.style.gap = "var(--space-3)";
    const liveStatusPreview = computeCurrentOpeningStatus({ ...d, hasSavedRecord: true });
    const hHeader = createEl("div", "card-header");
    hHeader.style.marginBlockEnd = "0";
    hHeader.append(
      createEl("h2", "", "2. Business Hours & Closures"),
      createEl(
        "span",
        `badge ${liveStatusPreview.isOpen ? "badge-success" : "badge-warning"}`,
        `Preview Now: ${liveStatusPreview.statusLabel} (${liveStatusPreview.todayHoursText})`
      )
    );
    hoursCard.append(hHeader);

    const hoursWrap = createEl("div", "table-wrapper");
    hoursWrap.tabIndex = 0;
    hoursWrap.setAttribute("role", "region");
    hoursWrap.setAttribute("aria-label", "Weekly Business Hours");
    const hoursTable = createEl("table", "orbit-table");
    const hHead = createEl("thead");
    const hHeadRow = createEl("tr");
    ["Day", "Open Time", "Close Time", "Closed"].forEach((colLabel) => {
      const th = createEl("th", "", colLabel);
      th.scope = "col";
      hHeadRow.append(th);
    });
    hHead.append(hHeadRow);

    const hBody = createEl("tbody");
    DAYS_OF_WEEK.forEach(({ key, label }) => {
      const rowData = d.businessHours[key] || { open: "08:00", close: "22:00", isClosed: false };
      const tr = createEl("tr");

      const dayTd = createEl("th", "", label);
      dayTd.scope = "row";
      const openTd = createEl("td");
      openTd.dataset.label = "Open Time";
      const openIn = createEl("input", "input-control");
      openIn.type = "time";
      openIn.value = rowData.open;
      openIn.disabled = Boolean(rowData.isClosed);
      openIn.setAttribute("aria-label", `${label} opening time`);
      openIn.addEventListener("change", () => {
        d.businessHours[key].open = openIn.value;
        markDirty();
      });
      openTd.append(openIn);

      const closeTd = createEl("td");
      closeTd.dataset.label = "Close Time";
      const closeIn = createEl("input", "input-control");
      closeIn.type = "time";
      closeIn.value = rowData.close;
      closeIn.disabled = Boolean(rowData.isClosed);
      closeIn.setAttribute("aria-label", `${label} closing time`);
      closeIn.addEventListener("change", () => {
        d.businessHours[key].close = closeIn.value;
        markDirty();
      });
      closeTd.append(closeIn);

      const closedTd = createEl("td");
      closedTd.dataset.label = "Closed";
      const closedCheck = document.createElement("input");
      closedCheck.type = "checkbox";
      closedCheck.checked = Boolean(rowData.isClosed);
      closedCheck.setAttribute("aria-label", `Mark ${label} as closed`);
      closedCheck.addEventListener("change", () => {
        d.businessHours[key].isClosed = closedCheck.checked;
        openIn.disabled = closedCheck.checked;
        closeIn.disabled = closedCheck.checked;
        markDirty();
      });
      closedTd.append(closedCheck);

      tr.append(dayTd, openTd, closeTd, closedTd);
      hBody.append(tr);
    });
    hoursTable.append(hHead, hBody);
    hoursWrap.append(hoursTable);
    hoursCard.append(hoursWrap);

    // Special Holiday Closures
    const closuresHeader = createEl("div", "card-header");
    closuresHeader.style.marginBlockEnd = "0";
    const addClosureBtn = createEl("button", "btn btn-secondary btn-sm", "+ Add Holiday Closure");
    addClosureBtn.type = "button";
    addClosureBtn.addEventListener("click", () => {
      const today = new Date().toISOString().slice(0, 10);
      d.specialClosures.push({ date: today, reason: "Public Holiday" });
      state.dirty = true;
      rerender();
    });
    closuresHeader.append(createEl("h3", "", "Special Holiday Closures"), addClosureBtn);
    hoursCard.append(closuresHeader);

    if (d.specialClosures.length === 0) {
      hoursCard.append(createEl("p", "hint", "No holiday closures scheduled."));
    } else {
      const cList = createEl("div");
      cList.style.display = "grid";
      cList.style.gap = "var(--space-2)";
      d.specialClosures.forEach((entry, idx) => {
        const row = createEl("div");
        row.style.display = "flex";
        row.style.flexWrap = "wrap";
        row.style.gap = "var(--space-2)";
        row.style.alignItems = "center";

        const dateIn = createEl("input", "input-control");
        dateIn.type = "date";
        dateIn.value = entry.date;
        dateIn.style.maxInlineSize = "11rem";
        dateIn.addEventListener("change", () => {
          entry.date = dateIn.value;
          markDirty();
        });

        const reasonIn = createEl("input", "input-control");
        reasonIn.type = "text";
        reasonIn.value = entry.reason;
        reasonIn.placeholder = "Closure reason (e.g., Diwali Holiday)";
        reasonIn.style.flex = "1";
        reasonIn.addEventListener("input", () => {
          entry.reason = reasonIn.value;
          markDirty();
        });

        const delBtn = createEl("button", "btn btn-ghost btn-sm", "Remove");
        delBtn.type = "button";
        delBtn.addEventListener("click", () => {
          d.specialClosures.splice(idx, 1);
          state.dirty = true;
          rerender();
        });

        row.append(dateIn, reasonIn, delBtn);
        cList.append(row);
      });
      hoursCard.append(cList);
    }

    // Temporary Opening-Hour Overrides
    const ovHeader = createEl("div", "card-header");
    ovHeader.style.marginBlockEnd = "0";
    const addOvBtn = createEl("button", "btn btn-secondary btn-sm", "+ Add Temporary Hour Change");
    addOvBtn.type = "button";
    addOvBtn.addEventListener("click", () => {
      const today = new Date().toISOString().slice(0, 10);
      d.temporaryOverrides.push({ date: today, open: "09:00", close: "18:00", isClosed: false, note: "" });
      state.dirty = true;
      rerender();
    });
    ovHeader.append(createEl("h3", "", "Temporary Opening-Hour Changes"), addOvBtn);
    hoursCard.append(ovHeader);

    if (d.temporaryOverrides.length === 0) {
      hoursCard.append(createEl("p", "hint", "No temporary opening-hour changes configured."));
    } else {
      const ovList = createEl("div");
      ovList.style.display = "grid";
      ovList.style.gap = "var(--space-2)";
      d.temporaryOverrides.forEach((entry, idx) => {
        const row = createEl("div");
        row.style.display = "flex";
        row.style.flexWrap = "wrap";
        row.style.gap = "var(--space-2)";
        row.style.alignItems = "center";

        const dateIn = createEl("input", "input-control");
        dateIn.type = "date";
        dateIn.value = entry.date;
        dateIn.style.maxInlineSize = "11rem";
        dateIn.addEventListener("change", () => {
          entry.date = dateIn.value;
          markDirty();
        });

        const openIn = createEl("input", "input-control");
        openIn.type = "time";
        openIn.value = entry.open;
        openIn.disabled = Boolean(entry.isClosed);
        openIn.style.maxInlineSize = "8.5rem";
        openIn.addEventListener("change", () => {
          entry.open = openIn.value;
          markDirty();
        });

        const closeIn = createEl("input", "input-control");
        closeIn.type = "time";
        closeIn.value = entry.close;
        closeIn.disabled = Boolean(entry.isClosed);
        closeIn.style.maxInlineSize = "8.5rem";
        closeIn.addEventListener("change", () => {
          entry.close = closeIn.value;
          markDirty();
        });

        const closedLabel = createEl("label");
        closedLabel.style.display = "inline-flex";
        closedLabel.style.alignItems = "center";
        closedLabel.style.gap = "var(--space-1)";
        const closedChk = document.createElement("input");
        closedChk.type = "checkbox";
        closedChk.checked = Boolean(entry.isClosed);
        closedChk.addEventListener("change", () => {
          entry.isClosed = closedChk.checked;
          openIn.disabled = closedChk.checked;
          closeIn.disabled = closedChk.checked;
          markDirty();
        });
        closedLabel.append(closedChk, document.createTextNode("Closed"));

        const noteIn = createEl("input", "input-control");
        noteIn.type = "text";
        noteIn.value = entry.note;
        noteIn.placeholder = "Note (e.g., Private event)";
        noteIn.style.flex = "1";
        noteIn.addEventListener("input", () => {
          entry.note = noteIn.value;
          markDirty();
        });

        const delBtn = createEl("button", "btn btn-ghost btn-sm", "Remove");
        delBtn.type = "button";
        delBtn.addEventListener("click", () => {
          d.temporaryOverrides.splice(idx, 1);
          state.dirty = true;
          rerender();
        });

        row.append(dateIn, openIn, closeIn, closedLabel, noteIn, delBtn);
        ovList.append(row);
      });
      hoursCard.append(ovList);
    }

    // --- SECTION 3: TAX & BILLING SETTINGS ---
    const billingCard = createEl("section", "card");
    billingCard.style.display = "grid";
    billingCard.style.gap = "var(--space-3)";
    billingCard.append(
      createEl("h2", "", "3. Tax & Billing Settings"),
      createEl(
        "p",
        "hint",
        "Applied strictly to future generated bills. Historical bills preserve their original totals and tax rates."
      )
    );

    const bGrid = createEl("div", "form-grid-2");

    const currencySelect = createEl("select", "select-control");
    currencySelect.id = "cfg-currency";
    SUPPORTED_CURRENCIES.forEach((c) => {
      const opt = createEl("option", "", c.label);
      opt.value = c.code;
      currencySelect.append(opt);
    });
    currencySelect.value = d.currencyCode;
    currencySelect.addEventListener("change", () => {
      const matched = SUPPORTED_CURRENCIES.find((c) => c.code === currencySelect.value);
      d.currencyCode = matched?.code || "INR";
      d.currencySymbol = matched?.symbol || "₹";
      markDirty();
    });

    const taxEnabledCheck = document.createElement("input");
    taxEnabledCheck.type = "checkbox";
    taxEnabledCheck.id = "cfg-tax-enabled";
    taxEnabledCheck.checked = Boolean(d.taxEnabled);
    taxEnabledCheck.addEventListener("change", () => {
      d.taxEnabled = taxEnabledCheck.checked;
      markDirty();
    });

    const taxNameIn = createEl("input", "input-control");
    taxNameIn.id = "cfg-tax-name";
    taxNameIn.type = "text";
    taxNameIn.value = d.taxName;
    taxNameIn.placeholder = "GST";
    taxNameIn.addEventListener("input", () => {
      d.taxName = taxNameIn.value;
      markDirty();
    });

    const taxRateIn = createEl("input", "input-control");
    taxRateIn.id = "cfg-tax-rate";
    taxRateIn.type = "number";
    taxRateIn.min = "0";
    taxRateIn.max = "100";
    taxRateIn.step = "0.1";
    taxRateIn.value = String(d.taxRate);
    taxRateIn.addEventListener("input", () => {
      d.taxRate = Number(taxRateIn.value || 0);
      markDirty();
    });

    const discEnabledCheck = document.createElement("input");
    discEnabledCheck.type = "checkbox";
    discEnabledCheck.id = "cfg-discount-enabled";
    discEnabledCheck.checked = Boolean(d.defaultDiscountEnabled);
    discEnabledCheck.addEventListener("change", () => {
      d.defaultDiscountEnabled = discEnabledCheck.checked;
      markDirty();
    });

    const discPctIn = createEl("input", "input-control");
    discPctIn.id = "cfg-discount-pct";
    discPctIn.type = "number";
    discPctIn.min = "0";
    discPctIn.max = "100";
    discPctIn.step = "0.5";
    discPctIn.value = String(d.defaultDiscountPercent);
    discPctIn.addEventListener("input", () => {
      d.defaultDiscountPercent = Number(discPctIn.value || 0);
      markDirty();
    });

    const taxToggleWrap = createEl("label", "field-group");
    taxToggleWrap.style.flexDirection = "row";
    taxToggleWrap.style.alignItems = "center";
    taxToggleWrap.style.gap = "var(--space-2)";
    taxToggleWrap.append(taxEnabledCheck, createEl("span", "", "Enable Tax on New Bills"));

    const discToggleWrap = createEl("label", "field-group");
    discToggleWrap.style.flexDirection = "row";
    discToggleWrap.style.alignItems = "center";
    discToggleWrap.style.gap = "var(--space-2)";
    discToggleWrap.append(discEnabledCheck, createEl("span", "", "Apply Default Store Discount"));

    bGrid.append(
      buildField("Currency", currencySelect),
      buildField("Tax Name", taxNameIn),
      buildField("Tax Percentage (%)", taxRateIn),
      buildField("Default Discount (%)", discPctIn)
    );

    const footerMsgIn = createEl("input", "input-control");
    footerMsgIn.id = "cfg-bill-footer";
    footerMsgIn.type = "text";
    footerMsgIn.value = d.billFooterMessage;
    footerMsgIn.placeholder = "Thank you for visiting CafeOrbit! Follow us @cafeorbit";
    footerMsgIn.addEventListener("input", () => {
      d.billFooterMessage = footerMsgIn.value;
      markDirty();
    });

    billingCard.append(
      taxToggleWrap,
      discToggleWrap,
      bGrid,
      buildField("Bill Footer Message", footerMsgIn)
    );

    // --- SECTION 4: ORDER SETTINGS ---
    const orderCard = createEl("section", "card");
    orderCard.style.display = "grid";
    orderCard.style.gap = "var(--space-3)";
    orderCard.append(createEl("h2", "", "4. Order Settings"));

    const ordEnabledCheck = document.createElement("input");
    ordEnabledCheck.type = "checkbox";
    ordEnabledCheck.id = "cfg-ordering-enabled";
    ordEnabledCheck.checked = Boolean(d.orderingEnabled);
    ordEnabledCheck.addEventListener("change", () => {
      d.orderingEnabled = ordEnabledCheck.checked;
      markDirty();
    });

    const ordAcceptCheck = document.createElement("input");
    ordAcceptCheck.type = "checkbox";
    ordAcceptCheck.id = "cfg-accepting-orders";
    ordAcceptCheck.checked = Boolean(d.acceptingOrders);
    ordAcceptCheck.addEventListener("change", () => {
      d.acceptingOrders = ordAcceptCheck.checked;
      markDirty();
    });

    const ordToggles = createEl("div", "form-grid-2");
    const ordT1 = createEl("label");
    ordT1.style.display = "inline-flex";
    ordT1.style.alignItems = "center";
    ordT1.style.gap = "var(--space-2)";
    ordT1.append(ordEnabledCheck, document.createTextNode("Customer Ordering Enabled"));

    const ordT2 = createEl("label");
    ordT2.style.display = "inline-flex";
    ordT2.style.alignItems = "center";
    ordT2.style.gap = "var(--space-2)";
    ordT2.append(ordAcceptCheck, document.createTextNode("Currently Accepting New Orders"));
    ordToggles.append(ordT1, ordT2);

    const oGrid = createEl("div", "form-grid-2");

    const prepIn = createEl("input", "input-control");
    prepIn.id = "cfg-prep-mins";
    prepIn.type = "number";
    prepIn.min = "1";
    prepIn.max = "240";
    prepIn.value = String(d.estimatedPrepMinutes);
    prepIn.addEventListener("input", () => {
      d.estimatedPrepMinutes = Number(prepIn.value || 0);
      markDirty();
    });

    const minOrdIn = createEl("input", "input-control");
    minOrdIn.id = "cfg-min-order";
    minOrdIn.type = "number";
    minOrdIn.min = "0";
    minOrdIn.step = "1";
    minOrdIn.value = String(d.minOrderAmount);
    minOrdIn.addEventListener("input", () => {
      d.minOrderAmount = Number(minOrdIn.value || 0);
      markDirty();
    });

    oGrid.append(
      buildField("Estimated Preparation Time (Minutes)", prepIn),
      buildField("Minimum Order Amount (0 = no minimum)", minOrdIn)
    );

    const ordMsgIn = createEl("input", "input-control");
    ordMsgIn.id = "cfg-order-message";
    ordMsgIn.type = "text";
    ordMsgIn.value = d.orderMessage;
    ordMsgIn.placeholder = "e.g., Freshly brewed to order — counter pickup at Counter 1.";
    ordMsgIn.addEventListener("input", () => {
      d.orderMessage = ordMsgIn.value;
      markDirty();
    });

    orderCard.append(
      ordToggles,
      oGrid,
      buildField("Order-Related Customer Message", ordMsgIn)
    );

    // --- SECTION 5: APPEARANCE & BRANDING ---
    const brandCard = createEl("section", "card");
    brandCard.style.display = "grid";
    brandCard.style.gap = "var(--space-3)";
    const bHeader = createEl("div", "card-header");
    bHeader.style.marginBlockEnd = "0";
    const resetColorsBtn = createEl("button", "btn btn-ghost btn-sm", "Reset Default Brand Colors");
    resetColorsBtn.type = "button";
    resetColorsBtn.addEventListener("click", () => {
      d.brandColors = { ...DEFAULT_BRAND_COLORS };
      state.dirty = true;
      rerender();
    });
    bHeader.append(createEl("h2", "", "5. Appearance & Branding"), resetColorsBtn);
    brandCard.append(bHeader);

    const welcomeIn = createEl("input", "input-control");
    welcomeIn.id = "cfg-welcome-msg";
    welcomeIn.type = "text";
    welcomeIn.value = d.welcomeMessage;
    welcomeIn.placeholder = "e.g., Artisan coffee, warm plates, and effortless cafe dining.";
    welcomeIn.addEventListener("input", () => {
      d.welcomeMessage = welcomeIn.value;
      markDirty();
    });

    const colorsGrid = createEl("div");
    colorsGrid.style.display = "grid";
    colorsGrid.style.gridTemplateColumns = "repeat(auto-fit, minmax(12rem, 1fr))";
    colorsGrid.style.gap = "var(--space-3)";
    [
      ["primary", "Primary Brand Color"],
      ["secondary", "Secondary Warm Color"],
      ["accent", "Accent Gold Color"],
    ].forEach(([colorKey, label]) => {
      const wrap = createEl("div", "field-group");
      const lbl = createEl("label", "field-label", label);
      lbl.setAttribute("for", `cfg-color-${colorKey}`);
      const row = createEl("div");
      row.style.display = "flex";
      row.style.gap = "var(--space-2)";
      row.style.alignItems = "center";

      const picker = document.createElement("input");
      picker.type = "color";
      picker.id = `cfg-color-${colorKey}`;
      picker.value = d.brandColors[colorKey] || DEFAULT_BRAND_COLORS[colorKey];

      const hexIn = createEl("input", "input-control");
      hexIn.type = "text";
      hexIn.value = d.brandColors[colorKey] || DEFAULT_BRAND_COLORS[colorKey];
      hexIn.maxLength = 7;

      picker.addEventListener("input", () => {
        d.brandColors[colorKey] = picker.value.toUpperCase();
        hexIn.value = d.brandColors[colorKey];
        markDirty();
      });
      hexIn.addEventListener("input", () => {
        d.brandColors[colorKey] = hexIn.value.toUpperCase();
        if (/^#[0-9A-F]{6}$/.test(d.brandColors[colorKey])) {
          picker.value = d.brandColors[colorKey];
        }
        markDirty();
      });

      row.append(picker, hexIn);
      wrap.append(lbl, row);
      colorsGrid.append(wrap);
    });

    brandCard.append(
      buildField("Customer-Facing Welcome Headline", welcomeIn),
      colorsGrid
    );

    // --- STICKY / BOTTOM ACTION BAR ---
    const actionBar = createEl("div", "card");
    actionBar.style.display = "flex";
    actionBar.style.flexWrap = "wrap";
    actionBar.style.justifyContent = "space-between";
    actionBar.style.alignItems = "center";
    actionBar.style.gap = "var(--space-3)";

    const actionInfo = createEl(
      "span",
      "hint",
      session?.user?.email
        ? `Authorized Super Master: ${session.user.email}`
        : "Super Master claim verification required to save."
    );

    const actionBtns = createEl("div", "sm-emp-actions");
    const cancelBtn = createEl("button", "btn btn-secondary btn-sm", "Cancel Unsaved Changes");
    cancelBtn.id = "sm-settings-cancel-btn";
    cancelBtn.type = "button";
    cancelBtn.disabled = !state.dirty || state.saving;
    cancelBtn.addEventListener("click", () => {
      state.draft = cloneSettings(state.saved);
      state.dirty = false;
      state.errorMsg = "";
      rerender();
      showToast({
        title: "Changes Discarded",
        message: "Reverted to last saved Cloud Firestore settings.",
        variant: "info",
      });
    });

    const saveBtn = createEl(
      "button",
      "btn btn-primary btn-sm",
      state.saving ? "Saving..." : "Save Changes"
    );
    saveBtn.id = "sm-settings-save-btn";
    saveBtn.type = "submit";
    saveBtn.disabled = state.saving;

    actionBtns.append(cancelBtn, saveBtn);
    actionBar.append(actionInfo, actionBtns);

    form.append(profileCard, hoursCard, billingCard, orderCard, brandCard, actionBar);

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const validation = validateCafeSettingsDraft(state.draft);
      if (!validation.valid) {
        state.errorMsg = Object.values(validation.errors)[0] || "Fix validation errors before saving.";
        rerender();
        return;
      }
      state.errorMsg = "";

      const confirmDialog = ensureConfirmSettingsDialog();
      const bodyEl = confirmDialog.querySelector("#sm-settings-confirm-body");
      const confirmSubmitBtn = confirmDialog.querySelector("#sm-settings-confirm-submit");
      const changeNotes = summarizeImportantChanges(state.saved, validation.sanitized);

      if (bodyEl) {
        const list = createEl("ul", "role-features");
        changeNotes.forEach((line) => list.append(createEl("li", "", line)));
        bodyEl.replaceChildren(
          createEl(
            "p",
            "hint",
            "Review the summary below before updating Firestore (`cafeSettings/default` and public display settings `cafeSettings/public`):"
          ),
          list
        );
      }

      if (confirmSubmitBtn) {
        const freshBtn = confirmSubmitBtn.cloneNode(true);
        confirmSubmitBtn.replaceWith(freshBtn);
        freshBtn.addEventListener("click", async () => {
          freshBtn.disabled = true;
          freshBtn.textContent = "Saving to Firestore...";
          state.saving = true;
          try {
            const savedRecord = await saveCafeSettingsRecord(validation.sanitized);
            state.saved = savedRecord;
            state.draft = cloneSettings(savedRecord);
            state.lastSavedSignature = JSON.stringify({ ...savedRecord, updatedAt: null });
            state.dirty = false;
            confirmDialog.close();
            showToast({
              title: "Cafe Settings Saved",
              message: "Updated in Cloud Firestore and published to storefront display.",
              variant: "success",
            });
            await onRefresh?.(true);
          } catch (err) {
            confirmDialog.close();
            state.errorMsg = err?.message || "Failed to save Cafe Settings.";
            rerender();
          } finally {
            state.saving = false;
          }
        });
      }

      confirmDialog.showModal();
    });

    container.replaceChildren(headerBar, banner, form);
  };

  renderForm();
}
