import {
  NOTIFICATION_EVENT_BACKEND_URL,
  markNotificationAsRead,
  sendSuperMasterNotification,
} from "../services/notification-service.js";
import { describeFirestoreError } from "../services/super-master-service.js";
import {
  NOTIFICATION_CATEGORIES,
  RECIPIENT_TYPE_OPTIONS,
  computeNotificationDashboardMetrics,
  filterNotifications,
  validateNotificationDraft,
} from "../utils/notification-validation.js";
import {
  createEl,
  createPaginationBar,
  formatDateTime,
  paginateList,
} from "../utils/dom-helpers.js";
import { showToast } from "./toast.js";

function collectKnownRecipients(snapshot) {
  const map = new Map();
  const addUser = (item, fallbackRole) => {
    const uid = String(item?.uid || item?.id || "").trim();
    if (!uid) return;
    if (map.has(uid)) return;
    map.set(uid, {
      uid,
      id: uid,
      fullName: String(item?.fullName || item?.name || item?.email || uid),
      email: String(item?.email || ""),
      role: String(item?.role || fallbackRole || "user"),
    });
  };

  (snapshot?.collections?.employees?.items || []).forEach((emp) => addUser(emp, emp.role || "employee"));
  (snapshot?.collections?.users?.items || []).forEach((usr) => addUser(usr, usr.role || "user"));

  return [...map.values()].sort((a, b) => a.fullName.localeCompare(b.fullName));
}

function ensureDetailDialog() {
  let dialog = document.getElementById("co-notif-detail-dialog");
  if (dialog) return dialog;

  dialog = document.createElement("dialog");
  dialog.id = "co-notif-detail-dialog";
  dialog.className = "orbit-dialog";
  dialog.setAttribute("aria-labelledby", "co-notif-detail-title");
  dialog.style.maxInlineSize = "34rem";

  const body = createEl("div");
  body.style.display = "grid";
  body.style.gap = "var(--space-3)";

  const head = createEl("div", "dialog-header");
  const titleEl = createEl("h2", "", "Notification Details");
  titleEl.id = "co-notif-detail-title";
  const closeTop = createEl("button", "dialog-close", "×");
  closeTop.type = "button";
  closeTop.setAttribute("aria-label", "Close Notification Details dialog");
  closeTop.dataset.notifDialogClose = "true";
  head.append(titleEl, closeTop);

  const metaWrap = createEl("div");
  metaWrap.id = "co-notif-detail-meta";
  metaWrap.style.display = "flex";
  metaWrap.style.flexWrap = "wrap";
  metaWrap.style.gap = "var(--space-2)";

  const msgEl = createEl("p");
  msgEl.id = "co-notif-detail-message";
  msgEl.style.whiteSpace = "pre-wrap";
  msgEl.style.lineHeight = "1.6";
  msgEl.style.padding = "var(--space-3)";
  msgEl.style.borderRadius = "var(--radius-md)";
  msgEl.style.background = "var(--surface-sunken, rgba(0,0,0,0.03))";

  const infoGrid = createEl("div");
  infoGrid.id = "co-notif-detail-info";
  infoGrid.style.display = "grid";
  infoGrid.style.gap = "var(--space-1)";
  infoGrid.style.fontSize = "var(--text-sm)";
  infoGrid.style.color = "var(--fg-muted)";

  const actions = createEl("div", "dialog-actions");
  actions.id = "co-notif-detail-actions";

  body.append(head, metaWrap, msgEl, infoGrid, actions);
  dialog.append(body);
  document.body.append(dialog);

  closeTop.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close();
  });

  return dialog;
}

/**
 * Opens an accessible notification detail modal on any CafeOrbit dashboard and
 * allows marking the notification as read in Firestore.
 */
export function openNotificationDetailModal(notif, { onMarkedRead } = {}) {
  if (!notif) return;
  const dialog = ensureDetailDialog();

  const titleEl = dialog.querySelector("#co-notif-detail-title");
  const metaWrap = dialog.querySelector("#co-notif-detail-meta");
  const msgEl = dialog.querySelector("#co-notif-detail-message");
  const infoGrid = dialog.querySelector("#co-notif-detail-info");
  const actions = dialog.querySelector("#co-notif-detail-actions");

  if (titleEl) titleEl.textContent = notif.title || "Notification";
  if (msgEl) msgEl.textContent = notif.message || "No message body provided.";

  if (metaWrap) {
    metaWrap.replaceChildren(
      createEl("span", "badge badge-gold", notif.category || "General Announcements"),
      createEl("span", `badge ${notif.isRead ? "badge-success" : "badge-warning"}`, notif.isRead ? "Read" : "Unread"),
      createEl("span", "badge badge-neutral", `Delivery: ${notif.deliveryStatus || "sent"}`)
    );
  }

  if (infoGrid) {
    infoGrid.replaceChildren(
      createEl("div", "", `Notification ID: ${notif.notificationId}`),
      createEl("div", "", `Recipient: ${notif.recipientLabel || notif.targetRole || notif.recipientId || "Audience"}`),
      createEl("div", "", `Created By: ${notif.createdBy || "Super Master"}`),
      createEl("div", "", `Sent At: ${formatDateTime(notif.createdAt)}`)
    );
  }

  if (actions) {
    actions.replaceChildren();
    if (!notif.isRead) {
      const readBtn = createEl("button", "btn btn-primary btn-sm", "Mark as Read");
      readBtn.type = "button";
      readBtn.addEventListener("click", async () => {
        readBtn.disabled = true;
        readBtn.textContent = "Updating...";
        try {
          await markNotificationAsRead(notif.notificationId);
          showToast({
            title: "Marked as Read",
            message: notif.title,
            variant: "success",
          });
          dialog.close();
          await onMarkedRead?.();
        } catch (err) {
          showToast({
            title: "Unable to Update Read Status",
            message: err?.message || "Firestore permission denied.",
            variant: "error",
          });
          readBtn.disabled = false;
          readBtn.textContent = "Mark as Read";
        }
      });
      actions.append(readBtn);
    }

    const closeBtn = createEl("button", "btn btn-ghost btn-sm", "Close");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => dialog.close());
    actions.append(closeBtn);
  }

  if (typeof dialog.showModal === "function") {
    dialog.showModal();
  }
}

/**
 * Shared notification presenter used by Customer, Chef, and Cashier workspaces
 * to render topbar bell badge counts, popover items, and inline notification inbox card.
 */
export function renderRoleNotificationCenter({
  countEl,
  popoverListEl,
  inboxMountEl,
  notifications = [],
  loading = false,
  error = null,
  uid = null,
  roleLabel = "Account",
  unreadOnly = false,
  onToggleUnreadOnly,
  onAfterRead,
}) {
  const sorted = filterNotifications(notifications, { currentUid: uid, category: "all", unreadOnly: false });
  const unreadCount = sorted.filter((n) => !n.isRead).length;

  if (countEl) {
    countEl.hidden = unreadCount === 0;
    countEl.textContent = String(unreadCount);
  }

  if (popoverListEl) {
    if (loading) {
      popoverListEl.replaceChildren(createEl("p", "hint", "Loading Firestore notifications..."));
    } else if (error) {
      popoverListEl.replaceChildren(createEl("p", "hint", describeFirestoreError(error)));
    } else if (sorted.length === 0) {
      popoverListEl.replaceChildren(createEl("p", "hint", "No notifications for your account yet."));
    } else {
      popoverListEl.replaceChildren(
        ...sorted.slice(0, 6).map((item) => {
          const row = createEl("div", "notification-item");
          row.style.cursor = "pointer";
          row.style.opacity = item.isRead ? "0.78" : "1";

          const topLine = createEl("div");
          topLine.style.display = "flex";
          topLine.style.justifyContent = "space-between";
          topLine.style.alignItems = "center";
          topLine.style.gap = "var(--space-2)";
          topLine.append(
            createEl("strong", "", item.title),
            createEl("span", `badge ${item.isRead ? "badge-neutral" : "badge-gold"}`, item.isRead ? "Read" : "New")
          );

          row.append(
            topLine,
            createEl("span", "", item.message),
            createEl("span", "hint", `${item.category} · ${formatDateTime(item.createdAt)}`)
          );
          row.addEventListener("click", () => {
            openNotificationDetailModal(item, { onMarkedRead: onAfterRead });
          });
          return row;
        })
      );
    }
  }

  if (inboxMountEl) {
    const card = createEl("section", "card");
    card.style.display = "grid";
    card.style.gap = "var(--space-3)";

    const head = createEl("div", "card-header");
    head.style.marginBlockEnd = "0";
    const titleGroup = createEl("div");
    titleGroup.append(
      createEl("h2", "", "Notifications"),
      createEl("p", "hint", `Live Firestore alerts scoped strictly to your ${roleLabel} account (${unreadCount} unread).`)
    );

    const headControls = createEl("div", "sm-emp-actions");
    const filterBtn = createEl(
      "button",
      `btn ${unreadOnly ? "btn-primary" : "btn-secondary"} btn-sm`,
      unreadOnly ? `Showing Unread (${unreadCount})` : "Filter: Unread Only"
    );
    filterBtn.type = "button";
    filterBtn.addEventListener("click", () => onToggleUnreadOnly?.());
    headControls.append(
      createEl("span", `badge ${unreadCount > 0 ? "badge-gold" : "badge-success"}`, `${unreadCount} Unread`),
      filterBtn
    );
    head.append(titleGroup, headControls);
    card.append(head);

    const visibleList = unreadOnly ? sorted.filter((n) => !n.isRead) : sorted;

    if (loading) {
      card.append(createEl("p", "hint", "Loading your notifications from Cloud Firestore..."));
    } else if (error) {
      card.append(createEl("div", "sm-chart-empty", describeFirestoreError(error)));
    } else if (visibleList.length === 0) {
      card.append(
        createEl(
          "div",
          "sm-chart-empty",
          unreadOnly
            ? "You have no unread notifications."
            : "No notifications delivered to your account yet."
        )
      );
    } else {
      const list = createEl("div", "notification-list");
      visibleList.slice(0, 12).forEach((n) => {
        const row = createEl("div", "notification-item");
        row.style.display = "flex";
        row.style.flexWrap = "wrap";
        row.style.justifyContent = "space-between";
        row.style.alignItems = "center";
        row.style.gap = "var(--space-3)";

        const info = createEl("div");
        info.style.display = "grid";
        info.style.gap = "var(--space-1)";
        info.append(
          createEl("strong", "", n.title),
          createEl("span", "", n.message),
          createEl("span", "hint", `${n.category} · From ${n.createdBy} · ${formatDateTime(n.createdAt)}`)
        );

        const actions = createEl("div", "sm-emp-actions");
        actions.append(
          createEl("span", `badge ${n.isRead ? "badge-neutral" : "badge-gold"}`, n.isRead ? "Read" : "Unread")
        );

        const viewBtn = createEl("button", "btn btn-ghost btn-sm", "View");
        viewBtn.type = "button";
        viewBtn.addEventListener("click", () => openNotificationDetailModal(n, { onMarkedRead: onAfterRead }));
        actions.append(viewBtn);

        if (!n.isRead) {
          const markBtn = createEl("button", "btn btn-secondary btn-sm", "Mark as Read");
          markBtn.type = "button";
          markBtn.addEventListener("click", async () => {
            markBtn.disabled = true;
            try {
              await markNotificationAsRead(n.notificationId);
              showToast({ title: "Notification Read", message: n.title, variant: "success" });
              await onAfterRead?.();
            } catch (err) {
              showToast({
                title: "Action Failed",
                message: err?.message || "Could not mark notification as read.",
                variant: "error",
              });
              markBtn.disabled = false;
            }
          });
          actions.append(markBtn);
        }

        row.append(info, actions);
        list.append(row);
      });
      card.append(list);
    }

    inboxMountEl.replaceChildren(card);
  }
}

const smModuleState = {
  search: "",
  category: "all",
  unreadOnly: false,
  page: 1,
  dialogWired: false,
  knownRecipients: [],
  onRefresh: null,
};

function wireSendNotificationDialog() {
  if (smModuleState.dialogWired) return;
  const dialog = document.getElementById("sm-notif-send-dialog");
  const form = document.getElementById("sm-notif-send-form");
  if (!dialog || !form) return;

  smModuleState.dialogWired = true;

  const recipientTypeEl = document.getElementById("sm-notif-recipient-type");
  const recipientUserWrap = document.getElementById("sm-notif-specific-wrap");
  const recipientUserEl = document.getElementById("sm-notif-recipient-id");
  const categoryEl = document.getElementById("sm-notif-category");
  const titleEl = document.getElementById("sm-notif-title");
  const messageEl = document.getElementById("sm-notif-message");
  const previewBtn = document.getElementById("sm-notif-preview-btn");
  const previewCard = document.getElementById("sm-notif-preview-card");
  const errorBox = document.getElementById("sm-notif-form-error");
  const submitBtn = document.getElementById("sm-notif-submit-btn");

  const readDraft = () => ({
    recipientType: recipientTypeEl?.value || "all_customers",
    recipientId: recipientUserEl?.value || "",
    category: categoryEl?.value || NOTIFICATION_CATEGORIES[0],
    title: titleEl?.value || "",
    message: messageEl?.value || "",
  });

  const syncSpecificVisibility = () => {
    const isSpecific = recipientTypeEl?.value === "specific_user";
    if (recipientUserWrap) recipientUserWrap.hidden = !isSpecific;
  };

  const renderPreview = ({ showValidationError = false } = {}) => {
    if (!previewCard) return false;
    const draft = readDraft();
    const check = validateNotificationDraft(draft, {
      knownRecipients: smModuleState.knownRecipients,
    });

    if (!check.valid) {
      previewCard.hidden = true;
      if (showValidationError && errorBox) {
        errorBox.hidden = false;
        errorBox.dataset.state = "error";
        errorBox.textContent = Object.values(check.errors)[0];
      }
      return false;
    }

    if (errorBox) {
      errorBox.hidden = true;
      delete errorBox.dataset.state;
    }
    const s = check.sanitized;
    previewCard.hidden = false;
    previewCard.replaceChildren(
      createEl("div", "hint", "Preview Before Sending"),
      (() => {
        const badges = createEl("div");
        badges.style.display = "flex";
        badges.style.flexWrap = "wrap";
        badges.style.gap = "var(--space-2)";
        badges.append(
          createEl("span", "badge badge-gold", s.category),
          createEl("span", "badge badge-neutral", `To: ${s.recipientLabel}`)
        );
        return badges;
      })(),
      createEl("strong", "", s.title),
      createEl("p", "", s.message),
      createEl("span", "hint", "Delivery channel: In-app Cloud Firestore notification (sent immediately).")
    );
    return true;
  };

  recipientTypeEl?.addEventListener("change", () => {
    syncSpecificVisibility();
    if (previewCard && !previewCard.hidden) renderPreview();
  });
  recipientUserEl?.addEventListener("change", () => {
    if (previewCard && !previewCard.hidden) renderPreview();
  });
  [categoryEl, titleEl, messageEl].forEach((el) => {
    el?.addEventListener("input", () => {
      if (previewCard && !previewCard.hidden) renderPreview();
    });
  });

  previewBtn?.addEventListener("click", () => {
    renderPreview({ showValidationError: true });
  });

  dialog.querySelectorAll("[data-close-notif-dialog]").forEach((btn) => {
    btn.addEventListener("click", () => dialog.close());
  });
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!renderPreview({ showValidationError: true })) return;

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Sending...";
    }

    try {
      const created = await sendSuperMasterNotification(readDraft(), {
        knownRecipients: smModuleState.knownRecipients,
      });
      showToast({
        title: "Notification Sent",
        message: `${created.title} (${created.recipientLabel})`,
        variant: "success",
      });
      dialog.close();
      await smModuleState.onRefresh?.(true);
    } catch (err) {
      if (errorBox) {
        errorBox.hidden = false;
        errorBox.dataset.state = "error";
        errorBox.textContent = err?.message || "Failed to create Firestore notification.";
      }
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "Send Notification";
      }
    }
  });
}

function openSendNotificationDialog(knownRecipients) {
  wireSendNotificationDialog();
  const dialog = document.getElementById("sm-notif-send-dialog");
  const form = document.getElementById("sm-notif-send-form");
  const recipientTypeEl = document.getElementById("sm-notif-recipient-type");
  const recipientUserWrap = document.getElementById("sm-notif-specific-wrap");
  const recipientUserEl = document.getElementById("sm-notif-recipient-id");
  const categoryEl = document.getElementById("sm-notif-category");
  const previewCard = document.getElementById("sm-notif-preview-card");
  const errorBox = document.getElementById("sm-notif-form-error");

  if (!dialog || !form) return;
  form.reset();
  if (previewCard) previewCard.hidden = true;
  if (errorBox) errorBox.hidden = true;

  if (recipientTypeEl) {
    recipientTypeEl.replaceChildren(
      ...RECIPIENT_TYPE_OPTIONS.map((opt) => {
        const o = createEl("option", "", opt.label);
        o.value = opt.key;
        return o;
      })
    );
  }

  if (categoryEl) {
    categoryEl.replaceChildren(
      ...NOTIFICATION_CATEGORIES.map((cat) => {
        const o = createEl("option", "", cat);
        o.value = cat;
        return o;
      })
    );
  }

  if (recipientUserEl) {
    if (knownRecipients.length === 0) {
      const emptyOpt = createEl("option", "", "No customer or employee accounts loaded yet");
      emptyOpt.value = "";
      recipientUserEl.replaceChildren(emptyOpt);
    } else {
      recipientUserEl.replaceChildren(
        ...knownRecipients.map((u) => {
          const opt = createEl("option", "", `${u.fullName} — ${u.role} (${u.email || u.uid.slice(0, 8)})`);
          opt.value = u.uid;
          return opt;
        })
      );
    }
  }

  if (recipientUserWrap) recipientUserWrap.hidden = true;
  if (typeof dialog.showModal === "function") dialog.showModal();
}

/**
 * Renders the Super Master Notification Management Dashboard (`#sm-view-notifications`).
 */
export function renderNotificationManagementModule(
  container,
  { snapshot, loading, session, onRefresh } = {}
) {
  if (!container) return;

  smModuleState.onRefresh = onRefresh;
  smModuleState.knownRecipients = collectKnownRecipients(snapshot);
  const currentUid = session?.user?.uid || null;

  const col = snapshot?.collections?.notifications;
  const rawItems = col?.ok ? col.items : [];
  const metrics = computeNotificationDashboardMetrics(rawItems, currentUid);

  // 1. Header Action Bar
  const headerBar = createEl("div", "sm-section-bar");
  const headerLeft = createEl("div");
  headerLeft.append(
    createEl("span", "badge badge-gold", "Step 17 · Notification Management"),
    createEl("p", "hint", "Send targeted announcements and audit real Firestore notification delivery across CafeOrbit roles.")
  );
  const headerRight = createEl("div", "sm-emp-actions");
  const refreshBtn = createEl("button", "btn btn-secondary btn-sm", "Refresh");
  refreshBtn.type = "button";
  refreshBtn.addEventListener("click", () => onRefresh?.(true));
  const sendBtn = createEl("button", "btn btn-primary btn-sm", "+ Send Notification");
  sendBtn.type = "button";
  sendBtn.addEventListener("click", () => openSendNotificationDialog(smModuleState.knownRecipients));
  headerRight.append(refreshBtn, sendBtn);
  headerBar.append(headerLeft, headerRight);

  // 2. Real Firestore Statistics KPI Cards (omit Scheduled since scheduling is unimplemented)
  const kpiGrid = createEl("section", "kpi-grid");
  kpiGrid.setAttribute("aria-label", "Notification Statistics");
  const unavailable = !loading && col && !col.ok;
  [
    ["Total Notifications", loading ? "..." : unavailable ? "Unavailable" : String(metrics.totalNotifications), "Firestore collection: notifications"],
    ["Sent Notifications", loading ? "..." : unavailable ? "Unavailable" : String(metrics.sentNotifications), "Confirmed in-app deliveries"],
    ["Unread Notifications", loading ? "..." : unavailable ? "Unavailable" : String(metrics.unreadNotifications), "Awaiting recipient read confirmation"],
  ].forEach(([label, val, note]) => {
    const card = createEl("article", "kpi-card");
    card.append(createEl("span", "kpi-label", label), createEl("strong", "kpi-value", val), createEl("span", "kpi-delta", note));
    kpiGrid.append(card);
  });

  // 3. Filter & Search Toolbar
  const toolbar = createEl("div", "sm-emp-toolbar");
  const searchInput = createEl("input", "input-control");
  searchInput.id = "sm-notif-search";
  searchInput.type = "search";
  searchInput.placeholder = "Search notifications by title, message, recipient, or ID...";
  searchInput.setAttribute("aria-label", "Search notifications");
  searchInput.value = smModuleState.search;

  const categorySelect = createEl("select", "select-control");
  categorySelect.setAttribute("aria-label", "Filter notifications by category");
  categorySelect.style.maxInlineSize = "15rem";
  const allCatOpt = createEl("option", "", "All Categories");
  allCatOpt.value = "all";
  categorySelect.append(allCatOpt);
  NOTIFICATION_CATEGORIES.forEach((cat) => {
    const opt = createEl("option", "", cat);
    opt.value = cat;
    categorySelect.append(opt);
  });
  categorySelect.value = smModuleState.category;

  const unreadLabel = createEl("label", "btn btn-secondary btn-sm");
  unreadLabel.style.display = "inline-flex";
  unreadLabel.style.alignItems = "center";
  unreadLabel.style.gap = "var(--space-2)";
  const unreadCheck = createEl("input");
  unreadCheck.type = "checkbox";
  unreadCheck.checked = smModuleState.unreadOnly;
  unreadLabel.append(unreadCheck, document.createTextNode("Unread Only"));

  toolbar.append(searchInput, categorySelect, unreadLabel);

  // 4. Notification Table Mount
  const tableCard = createEl("section", "card");
  tableCard.style.display = "grid";
  tableCard.style.gap = "var(--space-3)";
  const tableMount = createEl("div");

  const renderList = () => {
    const query = smModuleState.search.trim().toLowerCase();
    const filtered = filterNotifications(rawItems, {
      currentUid,
      category: smModuleState.category,
      unreadOnly: smModuleState.unreadOnly,
    }).filter((n) => {
      if (!query) return true;
      return (
        n.notificationId.toLowerCase().includes(query) ||
        n.title.toLowerCase().includes(query) ||
        n.message.toLowerCase().includes(query) ||
        n.recipientLabel.toLowerCase().includes(query) ||
        n.category.toLowerCase().includes(query) ||
        n.createdBy.toLowerCase().includes(query)
      );
    });

    if (loading) {
      tableMount.replaceChildren(createEl("p", "hint", "Loading notifications from Cloud Firestore..."));
      return;
    }
    if (col && !col.ok) {
      tableMount.replaceChildren(
        createEl("div", "sm-chart-empty", col.error?.message || "Unable to read notifications.")
      );
      return;
    }
    if (filtered.length === 0) {
      tableMount.replaceChildren(
        createEl("div", "sm-chart-empty", "No notifications match the current search or category filters.")
      );
      return;
    }

    const wrap = createEl("div", "table-wrapper");
    wrap.tabIndex = 0;
    wrap.setAttribute("role", "region");
    wrap.setAttribute("aria-label", "Notifications Table");
    const table = createEl("table", "orbit-table");
    const thead = createEl("thead");
    const hr = createEl("tr");
    ["Title & Message", "Category", "Recipient", "Created By", "Sent Date/Time", "Delivery", "Read Status", "Actions"].forEach((h) => {
      const th = createEl("th", "", h);
      th.scope = "col";
      hr.append(th);
    });
    thead.append(hr);

    const { pageItems, currentPage } = paginateList(filtered, smModuleState.page || 1, 10);
    smModuleState.page = currentPage;

    const tbody = createEl("tbody");
    pageItems.forEach((n) => {
      const tr = createEl("tr");

      const titleCell = createEl("th");
      titleCell.scope = "row";
      titleCell.append(createEl("strong", "", n.title), createEl("div", "hint", n.message.slice(0, 90) + (n.message.length > 90 ? "..." : "")));

      const catCell = createEl("td");
      catCell.dataset.label = "Category";
      catCell.append(createEl("span", "badge badge-gold", n.category));

      const recCell = createEl("td", "", n.recipientLabel);
      recCell.dataset.label = "Recipient";
      const actorCell = createEl("td", "", n.createdBy);
      actorCell.dataset.label = "Created By";
      const dateCell = createEl("td", "", formatDateTime(n.createdAt));
      dateCell.dataset.label = "Sent Date/Time";

      const delivCell = createEl("td");
      delivCell.dataset.label = "Delivery";
      delivCell.append(createEl("span", "badge badge-success", n.deliveryStatus));

      const readCell = createEl("td");
      readCell.dataset.label = "Read Status";
      readCell.append(
        createEl("span", `badge ${n.isRead ? "badge-neutral" : "badge-warning"}`, n.isRead ? "Read" : "Unread")
      );

      const actCell = createEl("td");
      actCell.dataset.label = "Actions";
      const btnGroup = createEl("div", "sm-emp-actions");
      const viewBtn = createEl("button", "btn btn-ghost btn-sm", "View");
      viewBtn.type = "button";
      viewBtn.addEventListener("click", () => {
        openNotificationDetailModal(n, { onMarkedRead: () => onRefresh?.(true) });
      });
      btnGroup.append(viewBtn);

      if (!n.isRead) {
        const readBtn = createEl("button", "btn btn-secondary btn-sm", "Mark Read");
        readBtn.type = "button";
        readBtn.addEventListener("click", async () => {
          readBtn.disabled = true;
          try {
            await markNotificationAsRead(n.notificationId);
            showToast({ title: "Marked as Read", message: n.title, variant: "success" });
            await onRefresh?.(true);
          } catch (err) {
            showToast({
              title: "Update Failed",
              message: err?.message || "Permission denied.",
              variant: "error",
            });
            readBtn.disabled = false;
          }
        });
        btnGroup.append(readBtn);
      }

      actCell.append(btnGroup);
      tr.append(titleCell, catCell, recCell, actorCell, dateCell, delivCell, readCell, actCell);
      tbody.append(tr);
    });

    table.append(thead, tbody);
    wrap.append(table);
    const pager = createPaginationBar({
      totalItems: filtered.length,
      currentPage,
      pageSize: 10,
      onPageChange: (next) => {
        smModuleState.page = next;
        renderList();
      },
    });
    tableMount.replaceChildren(wrap, pager);
  };

  searchInput.addEventListener("input", () => {
    smModuleState.search = searchInput.value;
    smModuleState.page = 1;
    renderList();
  });
  categorySelect.addEventListener("change", () => {
    smModuleState.category = categorySelect.value;
    smModuleState.page = 1;
    renderList();
  });
  unreadCheck.addEventListener("change", () => {
    smModuleState.unreadOnly = unreadCheck.checked;
    smModuleState.page = 1;
    renderList();
  });

  renderList();
  tableCard.append(toolbar, tableMount);

  // 5. Honest Automatic Event Triggers & Web Push Disclosure
  const backendCard = createEl("section", "card");
  backendCard.style.display = "grid";
  backendCard.style.gap = "var(--space-2)";
  const bh = createEl("div", "card-header");
  bh.style.marginBlockEnd = "0";
  bh.append(
    createEl("h2", "", "Automatic Events & Push Status"),
    createEl(
      "span",
      "badge badge-neutral",
      NOTIFICATION_EVENT_BACKEND_URL ? "Cloud Functions Connected" : "In-App Firestore Only"
    )
  );
  backendCard.append(
    bh,
    createEl(
      "p",
      "hint",
      "In-app notifications are persisted in Cloud Firestore (`notifications`). Owner-initiated operational events emit idempotent `EVT-*` records cleanly. Automatic cross-role triggers from customer/chef/cashier writes and browser Web Push (FCM / VAPID) require Cloud Functions backend deployment without paid push/SMS providers."
    )
  );

  container.replaceChildren(headerBar, kpiGrid, tableCard, backendCard);
}
