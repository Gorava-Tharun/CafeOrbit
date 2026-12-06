/**
 * Interactive category filter for Featured Foods and Category Card jump links.
 */
export function initMenuFilter() {
  const filterButtons = document.querySelectorAll(".filter-pill[data-filter]");
  const list = document.getElementById("menu-preview-list");
  if (!filterButtons.length || !list) return;

  const items = list.querySelectorAll(".menu-preview-item[data-category]");

  const applyFilter = (selected) => {
    filterButtons.forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.filter === selected));
    });

    items.forEach((item) => {
      const matches = selected === "all" || item.dataset.category === selected;
      item.toggleAttribute("hidden", !matches);
    });
  };

  filterButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      applyFilter(btn.dataset.filter || "all");
    });
  });

  document.querySelectorAll("[data-category-jump]").forEach((card) => {
    card.addEventListener("click", () => {
      const targetCategory = card.dataset.categoryJump;
      if (targetCategory) {
        applyFilter(targetCategory);
      }
    });
  });
}
