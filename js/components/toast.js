/**
 * Accessible Toast Notification Manager using popover="manual"
 * with polite live-region / ariaNotify announcements and focus-safe auto-dismiss.
 */

function getToastRegion() {
  let region = document.getElementById("orbit-toast-region");
  if (!region) {
    region = document.createElement("div");
    region.id = "orbit-toast-region";
    region.className = "toast-region";
    region.setAttribute("role", "region");
    region.setAttribute("aria-label", "Notifications");
    region.setAttribute("popover", "manual");
    document.body.append(region);
  }
  return region;
}

function announceToast(message) {
  if (typeof document.ariaNotify === "function") {
    document.ariaNotify(message);
    return;
  }
  let live = document.getElementById("orbit-toast-live");
  if (!live) {
    live = document.createElement("div");
    live.id = "orbit-toast-live";
    live.setAttribute("aria-live", "polite");
    live.className = "visually-hidden";
    document.body.append(live);
  }
  live.textContent = "";
  setTimeout(() => {
    live.textContent = message;
  }, 50);
}

/**
 * Displays a stackable toast message.
 * @param {object} options
 * @param {string} options.title
 * @param {string} [options.message]
 * @param {"info"|"success"|"warning"|"error"} [options.variant="info"]
 * @param {number} [options.duration=5000] Set 0 for sticky toast
 */
export function showToast({ title, message = "", variant = "info", duration = 5000 }) {
  // Skip surfacing transient toasts behind an open modal dialog
  if (document.querySelector("dialog[open]")) return null;

  const region = getToastRegion();
  const toast = document.createElement("div");
  toast.className = "orbit-toast";
  toast.dataset.variant = variant;

  const body = document.createElement("div");
  body.className = "orbit-toast-body";

  const titleEl = document.createElement("strong");
  titleEl.className = "orbit-toast-title";
  titleEl.textContent = title;
  body.append(titleEl);

  if (message) {
    const msgEl = document.createElement("span");
    msgEl.className = "orbit-toast-msg";
    msgEl.textContent = message;
    body.append(msgEl);
  }

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "orbit-toast-close";
  closeBtn.setAttribute("aria-label", "Dismiss notification");
  closeBtn.textContent = "×";

  toast.append(body, closeBtn);
  region.append(toast);

  if (typeof region.showPopover === "function") {
    try {
      region.showPopover();
    } catch {
      // Already open or fallback fixed positioning
    }
  }

  announceToast(message ? `${title}: ${message}` : title);

  let timerId = null;
  let removed = false;

  const dismiss = () => {
    if (removed) return;
    removed = true;
    clearTimeout(timerId);
    toast.remove();
    if (!region.children.length && typeof region.hidePopover === "function") {
      try {
        region.hidePopover();
      } catch {}
    }
  };

  const schedule = () => {
    if (duration <= 0) return;
    clearTimeout(timerId);
    timerId = setTimeout(dismiss, duration);
  };

  closeBtn.addEventListener("click", dismiss);
  toast.addEventListener("focusin", () => clearTimeout(timerId));
  toast.addEventListener("focusout", () => {
    if (!toast.contains(document.activeElement)) schedule();
  });
  toast.addEventListener("mouseenter", () => clearTimeout(timerId));
  toast.addEventListener("mouseleave", schedule);

  schedule();
  return toast;
}
