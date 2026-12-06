/**
 * Single-tree responsive site navigation bar.
 * Switches between native popover menu (narrow) and inline bar (wide)
 * based on actual row fit measured via ResizeObserver.
 */

export function initNavbar() {
  const header = document.querySelector("[data-navbar]");
  if (!header) return;

  const inner = header.querySelector(".header-inner");
  const menu = header.querySelector("#site-menu");
  const menuBtn = header.querySelector(".menu-button");
  if (!inner || !menu || !menuBtn) return;

  // Load popover polyfill only if browser lacks native Popover API
  if (!Object.hasOwn(HTMLElement.prototype, "popover")) {
    import("https://unpkg.com/@oddbird/popover-polyfill@latest/dist/popover.min.js").catch(() => {});
  }

  let lastCollapsedWidth = 0;

  const syncLayout = () => {
    const currentWidth = header.getBoundingClientRect().width;
    const wasWide = header.classList.contains("is-wide");

    // Avoid thrashing while collapsed unless the header grew wider
    if (!wasWide && currentWidth <= lastCollapsedWidth) {
      return;
    }

    const wasOpen = !wasWide && menu.matches(":popover-open");
    if (wasOpen && typeof menu.hidePopover === "function") {
      menu.hidePopover();
    }

    header.classList.add("is-measuring", "is-wide");
    menu.removeAttribute("popover");

    const fitsInline = inner.scrollWidth <= inner.clientWidth;

    if (fitsInline) {
      lastCollapsedWidth = 0;
      menuBtn.setAttribute("aria-expanded", "false");
    } else {
      header.classList.remove("is-wide");
      menu.setAttribute("popover", "auto");
      lastCollapsedWidth = currentWidth;
      if (wasOpen && typeof menu.showPopover === "function") {
        menu.showPopover();
      }
    }

    requestAnimationFrame(() => {
      header.classList.remove("is-measuring");
    });
  };

  menu.addEventListener("toggle", (event) => {
    const isOpen = event.newState === "open";
    menuBtn.setAttribute("aria-expanded", String(isOpen));
  });

  // Close mobile popover when clicking an in-page anchor link
  menu.addEventListener("click", (event) => {
    const link = event.target.closest("a[href^='#']");
    if (link && !header.classList.contains("is-wide") && typeof menu.hidePopover === "function") {
      menu.hidePopover();
    }
  });

  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(() => syncLayout());
    observer.observe(header);
    observer.observe(menu);
  } else {
    window.addEventListener("resize", syncLayout);
  }

  syncLayout();
}
