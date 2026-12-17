import { subscribeToRoleOrders, updateOrderStatusRecord } from "../services/order-service.js";
import { describeFirestoreError } from "../services/super-master-service.js";
import { USER_ROLES } from "../utils/constants.js";
import { createEl, createPaginationBar, formatDateTime, paginateList } from "../utils/dom-helpers.js";
import {
  canSessionUpdateKot,
  formatKotElapsedTimer,
  partitionKotBoardOrders,
  resolveKotActionSpec,
  validateKotTicket,
  validateKotTransition,
} from "../utils/kot-validation.js";
import { showToast } from "./toast.js";

/**
 * Reusable Kitchen Display System (KDS) component for Chef and Super Master monitoring.
 * Renders real-time KOT lanes (`New & Accepted`, `Preparing`, `Ready for Pass`),
 * validates every ticket & status transition via `kot-validation.js`, guards against
 * duplicate submissions, and syncs live prep timers cleanly.
 */
export async function initKitchenDisplay(
  mount,
  session,
  { boardClass = "kds-board", onNotificationsAttach = null } = {}
) {
  if (!mount) return () => {};

  const actorUid = session?.user?.uid || "";
  const actorRole = session?.role || USER_ROLES.CHEF;
  const authCheck = canSessionUpdateKot(session);

  const state = {
    loading: true,
    error: null,
    orders: [],
    historyPage: 1,
    inFlightIds: new Set(),
  };

  const queueMount = createEl("div");
  queueMount.style.display = "grid";
  queueMount.style.gap = "var(--space-5)";
  const notifMount = createEl("div");
  mount.replaceChildren(queueMount, notifMount);

  const buildTicket = (ord) => {
    const ticket = createEl("article", "kds-ticket");
    ticket.dataset.orderId = ord.id;
    ticket.dataset.kotStatus = ord.orderStatus;

    const timer = formatKotElapsedTimer(ord.createdAt);
    const ticketCheck = validateKotTicket(ord);

    const head = createEl("div", "kds-ticket-head");
    const leftHead = createEl("div");
    const serviceText = ord.tableNumber
      ? `${ord.orderType} (${ord.tableNumber})`
      : ord.orderType || "Counter Pickup";
    leftHead.append(
      createEl("strong", "", ord.orderNumber),
      createEl("span", "hint", ` · ${serviceText}`)
    );

    const timerBadge = createEl(
      "span",
      `kds-timer${timer.urgent ? " is-urgent" : ""}`,
      `Prep: ${timer.text}`
    );
    if (timer.ms) timerBadge.dataset.kdsStartMs = String(timer.ms);
    head.append(leftHead, timerBadge);

    const customerLine = createEl(
      "div",
      "hint",
      `${ord.customerName} · ${formatDateTime(ord.createdAt)}`
    );

    const itemsUl = createEl("ul", "kds-items-list");
    if (ticketCheck.itemsCheck.normalizedItems.length > 0) {
      ticketCheck.itemsCheck.normalizedItems.forEach((it) => {
        itemsUl.append(createEl("li", "", `${it.quantity}× ${it.name}`));
      });
    } else if (ord.items.length > 0) {
      ord.items.forEach((it) => {
        itemsUl.append(createEl("li", "", `${it.quantity}× ${it.name}`));
      });
    } else {
      itemsUl.append(createEl("li", "", ord.itemsSummary || "No items recorded"));
    }

    ticket.append(head, customerLine, itemsUl);

    if (!ticketCheck.valid) {
      const warn = createEl("div", "badge badge-error", ticketCheck.errors[0] || "Invalid KOT data");
      warn.style.justifySelf = "start";
      ticket.append(warn);
    }

    if (ord.notes) {
      const noteEl = createEl("div", "badge badge-warning", `Note: ${ord.notes}`);
      noteEl.style.justifySelf = "start";
      ticket.append(noteEl);
    }

    const actions = createEl("div", "sm-emp-actions");
    actions.append(
      createEl("span", `badge ${ord.orderStatusMeta.badgeClass}`, ord.orderStatusMeta.label)
    );

    const actionSpec = authCheck.allowed ? resolveKotActionSpec(ord.orderStatus, actorRole) : null;
    if (actionSpec) {
      const isPending = state.inFlightIds.has(ord.id);
      const btn = createEl(
        "button",
        `btn ${actionSpec.btnClass} btn-sm`,
        isPending ? "Updating..." : actionSpec.label
      );
      btn.type = "button";
      btn.disabled = isPending || !ticketCheck.valid;
      btn.dataset.kotAction = actionSpec.nextStatus;

      btn.addEventListener("click", async () => {
        if (state.inFlightIds.has(ord.id)) return;

        const sessionGuard = canSessionUpdateKot(session);
        if (!sessionGuard.allowed) {
          showToast({ title: "Unauthorized", message: sessionGuard.error, variant: "error" });
          return;
        }

        const transitionCheck = validateKotTransition({
          order: ord,
          nextStatus: actionSpec.nextStatus,
          actorRole,
          expectedCurrentStatus: ord.orderStatus,
        });
        if (!transitionCheck.valid) {
          showToast({ title: "Transition Blocked", message: transitionCheck.error, variant: "warning" });
          return;
        }

        state.inFlightIds.add(ord.id);
        btn.disabled = true;
        btn.textContent = "Updating...";

        try {
          await updateOrderStatusRecord(ord.id, actionSpec.nextStatus, {
            note: actionSpec.note,
            expectedCurrentStatus: ord.orderStatus,
          });
          showToast({ title: actionSpec.toastTitle, message: ord.orderNumber, variant: "success" });
        } catch (err) {
          showToast({
            title: "Update Failed",
            message: err?.message || "Permission denied.",
            variant: "error",
          });
        } finally {
          state.inFlightIds.delete(ord.id);
          render();
        }
      });

      actions.append(btn);
    }

    ticket.append(actions);
    return ticket;
  };

  const render = () => {
    const { incoming, preparing, ready, history } = partitionKotBoardOrders(state.orders);

    const kpis = createEl("section", "kpi-grid");
    kpis.setAttribute("aria-label", "Live Kitchen Metrics");
    [
      [
        "Incoming Tickets",
        state.loading ? "..." : state.error ? "Unavailable" : String(incoming.length),
        "Pending acceptance or prep",
      ],
      [
        "Preparing",
        state.loading ? "..." : state.error ? "Unavailable" : String(preparing.length),
        "Currently on station",
      ],
      [
        "Ready for Pass",
        state.loading ? "..." : state.error ? "Unavailable" : String(ready.length),
        "Awaiting counter handover",
      ],
      [
        "Order History",
        state.loading ? "..." : state.error ? "Unavailable" : String(history.length),
        "Completed / closed tickets",
      ],
    ].forEach(([l, v, n]) => {
      const c = createEl("article", "kpi-card");
      c.append(
        createEl("span", "kpi-label", l),
        createEl("strong", "kpi-value", v),
        createEl("span", "kpi-delta", n)
      );
      kpis.append(c);
    });

    const boardWrap = createEl("section");
    boardWrap.style.display = "grid";
    boardWrap.style.gap = "var(--space-3)";

    if (state.loading) {
      boardWrap.append(createEl("div", "card", "Loading live kitchen orders from Cloud Firestore..."));
    } else if (state.error) {
      boardWrap.append(createEl("div", "sm-chart-empty", describeFirestoreError(state.error)));
    } else {
      const board = createEl("div", boardClass);
      [
        {
          title: "New & Accepted",
          badgeClass: "badge-warning",
          list: incoming,
          emptyText: "No incoming orders right now.",
        },
        {
          title: "Preparing",
          badgeClass: "badge-gold",
          list: preparing,
          emptyText: "No orders currently cooking.",
        },
        {
          title: "Ready for Pass",
          badgeClass: "badge-success",
          list: ready,
          emptyText: "No orders waiting on pass.",
        },
      ].forEach((laneSpec) => {
        const lane = createEl("article", "kds-lane");
        const head = createEl("div", "kds-lane-head");
        head.append(
          createEl("h2", "", laneSpec.title),
          createEl("span", `badge ${laneSpec.badgeClass}`, String(laneSpec.list.length))
        );
        lane.append(head);

        if (laneSpec.list.length === 0) {
          lane.append(createEl("p", "hint", laneSpec.emptyText));
        } else {
          laneSpec.list.forEach((ord) => lane.append(buildTicket(ord)));
        }
        board.append(lane);
      });
      boardWrap.append(board);
    }

    const historyCard = createEl("section", "card");
    historyCard.style.display = "grid";
    historyCard.style.gap = "var(--space-3)";
    const hh = createEl("div", "card-header");
    hh.style.marginBlockEnd = "0";
    hh.append(
      createEl("h2", "", "Kitchen Order History"),
      createEl("span", "badge badge-neutral", `${history.length} total`)
    );
    historyCard.append(hh);

    if (state.loading) {
      historyCard.append(createEl("p", "hint", "Loading completed kitchen history..."));
    } else if (state.error) {
      historyCard.append(createEl("p", "hint", "Kitchen order history unavailable until permissions resolve."));
    } else if (history.length === 0) {
      historyCard.append(
        createEl("p", "hint", "Completed kitchen tickets appear here once orders finish.")
      );
    } else {
      const pageData = paginateList(history, state.historyPage, 6);
      state.historyPage = pageData.page;
      const wrap = createEl("div", "table-wrapper");
      const tbl = createEl("table", "orbit-table");
      const thead = createEl("thead");
      const hr = createEl("tr");
      ["Order ID", "Service / Table", "Items", "Status", "Time"].forEach((c) => {
        const th = createEl("th", "", c);
        th.scope = "col";
        hr.append(th);
      });
      thead.append(hr);

      const tbody = createEl("tbody");
      pageData.slice.forEach((ord) => {
        const tr = createEl("tr");
        const th = createEl("th", "", ord.orderNumber);
        th.scope = "row";
        const svc = createEl(
          "td",
          "",
          ord.tableNumber ? `${ord.orderType} (${ord.tableNumber})` : ord.orderType
        );
        svc.dataset.label = "Service / Table";
        const itemsTd = createEl("td", "", ord.itemsSummary);
        itemsTd.dataset.label = "Items";
        const stTd = createEl("td");
        stTd.dataset.label = "Status";
        stTd.append(
          createEl("span", `badge ${ord.orderStatusMeta.badgeClass}`, ord.orderStatusMeta.label)
        );
        const dtTd = createEl("td", "", formatDateTime(ord.createdAt));
        dtTd.dataset.label = "Time";
        tr.append(th, svc, itemsTd, stTd, dtTd);
        tbody.append(tr);
      });

      tbl.append(thead, tbody);
      wrap.append(tbl);
      historyCard.append(wrap);

      const pager = createPaginationBar({
        totalItems: pageData.totalItems,
        currentPage: pageData.page,
        pageSize: pageData.pageSize,
        onPageChange: (nextPage) => {
          state.historyPage = nextPage;
          render();
        },
      });
      if (pager) historyCard.append(pager);
    }

    queueMount.replaceChildren(kpis, boardWrap, historyCard);
  };

  render();

  if (mount._kdsTimerId) {
    clearInterval(mount._kdsTimerId);
    mount._kdsTimerId = null;
  }
  mount._kdsTimerId = setInterval(() => {
    if (!mount.isConnected) {
      clearInterval(mount._kdsTimerId);
      mount._kdsTimerId = null;
      return;
    }
    const nowMs = Date.now();
    queueMount.querySelectorAll("[data-kds-start-ms]").forEach((badge) => {
      const ms = Number(badge.dataset.kdsStartMs);
      if (!ms) return;
      const timer = formatKotElapsedTimer(new Date(ms), nowMs);
      badge.textContent = `Prep: ${timer.text}`;
      badge.className = `kds-timer${timer.urgent ? " is-urgent" : ""}`;
    });
  }, 30000);

  if (typeof onNotificationsAttach === "function") {
    await onNotificationsAttach(notifMount);
  }

  const unsubscribeOrders = await subscribeToRoleOrders({
    role: actorRole,
    uid: actorUid,
    onUpdate: (orders) => {
      state.loading = false;
      state.error = null;
      state.orders = orders;
      render();
    },
    onError: (err) => {
      state.loading = false;
      state.error = err;
      render();
    },
  });

  return () => {
    if (mount._kdsTimerId) {
      clearInterval(mount._kdsTimerId);
      mount._kdsTimerId = null;
    }
    if (typeof unsubscribeOrders === "function") {
      unsubscribeOrders();
    }
  };
}
