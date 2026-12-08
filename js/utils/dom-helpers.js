import { toDateSafe } from "./super-master-analytics.js";

/**
 * Creates a DOM element with optional class name and plain-text content
 * (using `textContent` to eliminate XSS risks).
 */
export function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

/**
 * Formats Firestore timestamps, Date instances, or ISO strings into en-IN date/time.
 */
export function formatDateTime(value, fallback = "—") {
  const d = toDateSafe(value);
  if (!d) return fallback;
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Updates an accessible status/error `.form-banner` container cleanly.
 */
export function showBanner(el, state, message) {
  if (!el) return;
  if (!message) {
    el.hidden = true;
    delete el.dataset.state;
    el.textContent = "";
    return;
  }
  el.hidden = false;
  el.dataset.state = state;
  el.textContent = message;
}

/**
 * Slices an array to the current 1-based page and clamps invalid page numbers.
 */
export function paginateList(items = [], currentPage = 1, pageSize = 10) {
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.max(1, Math.min(totalPages, Number(currentPage) || 1));
  const startIdx = (safePage - 1) * pageSize;
  return {
    page: safePage,
    currentPage: safePage,
    totalPages,
    totalItems,
    pageSize,
    slice: items.slice(startIdx, startIdx + pageSize),
    pageItems: items.slice(startIdx, startIdx + pageSize),
  };
}

/**
 * Builds an accessible pagination control bar when `totalItems > pageSize`.
 */
export function createPaginationBar({ totalItems, currentPage = 1, pageSize = 10, onPageChange }) {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  if (totalItems <= pageSize) return document.createDocumentFragment();

  const safePage = Math.max(1, Math.min(totalPages, Number(currentPage) || 1));
  const bar = createEl("nav", "orbit-pagination");
  bar.setAttribute("aria-label", "Table Pagination");

  const startNum = (safePage - 1) * pageSize + 1;
  const endNum = Math.min(totalItems, safePage * pageSize);
  const meta = createEl(
    "span",
    "orbit-pagination-meta",
    `Showing ${startNum}–${endNum} of ${totalItems} · Page ${safePage} of ${totalPages}`
  );

  const actions = createEl("div", "orbit-pagination-actions");
  const prevBtn = createEl("button", "btn btn-secondary btn-sm", "Previous");
  prevBtn.type = "button";
  prevBtn.disabled = safePage <= 1;
  prevBtn.addEventListener("click", () => onPageChange?.(safePage - 1));

  const nextBtn = createEl("button", "btn btn-secondary btn-sm", "Next");
  nextBtn.type = "button";
  nextBtn.disabled = safePage >= totalPages;
  nextBtn.addEventListener("click", () => onPageChange?.(safePage + 1));

  actions.append(prevBtn, nextBtn);
  bar.append(meta, actions);
  return bar;
}
