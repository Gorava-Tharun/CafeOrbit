import {
  EMPLOYEE_ROLE_LABELS,
  filterEmployees,
} from "../utils/employee-validation.js";
import { attachFieldValidators, validateFormAndFocus } from "../utils/validation.js";
import {
  setEmployeeActiveStatus,
  submitEmployeeOnboarding,
  updateEmployeeRecord,
} from "../services/employee-service.js";
import { showToast } from "./toast.js";

function createEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  return el;
}

function getInitials(name, fallback = "EM") {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return fallback;
  return parts.slice(0, 2).map((p) => p[0].toUpperCase()).join("");
}

function buildAvatarNode(emp, className = "sm-emp-avatar") {
  const wrap = createEl("span", className);
  if (emp?.photoURL) {
    const img = document.createElement("img");
    img.src = emp.photoURL;
    img.alt = `${emp.fullName || "Employee"} portrait`;
    wrap.append(img);
  } else {
    wrap.textContent = getInitials(emp?.fullName, emp?.role === "chef" ? "CH" : "CA");
  }
  return wrap;
}

function showDialogBanner(banner, state, message) {
  if (!banner) return;
  if (!message) {
    banner.hidden = true;
    delete banner.dataset.state;
    banner.textContent = "";
    return;
  }
  banner.hidden = false;
  banner.dataset.state = state;
  banner.textContent = message;
}

/**
 * Renders and manages the Step 7 Employee Management module inside the
 * Super Master Dashboard (`#sm-view-employees`).
 */
export function renderEmployeeManagementModule(container, { snapshot, loading, onRefresh }) {
  if (!container) return;

  const state = container._smEmpState || {
    search: "",
    role: "all",
    status: "all",
    latestEmployees: [],
    onRefresh,
  };
  state.onRefresh = onRefresh;
  const employeesCol = snapshot?.collections?.employees;
  state.latestEmployees = employeesCol?.ok ? employeesCol.items : [];
  container._smEmpState = state;

  bindEmployeeDialogsOnce(state);

  const employees = state.latestEmployees;
  const chefCount = employees.filter((e) => e.role === "chef").length;
  const cashierCount = employees.filter((e) => e.role === "cashier").length;
  const activeCount = employees.filter((e) => e.isActive !== false).length;

  // Header & Summary Card
  const card = createEl("article", "card");
  card.style.display = "grid";
  card.style.gap = "var(--space-4)";

  const header = createEl("div", "card-header");
  header.style.marginBlockEnd = "0";
  const headerInfo = createEl("div");
  headerInfo.append(
    createEl("h2", "", "Employee Management"),
    createEl(
      "p",
      "hint",
      "Manage Chef and Cashier staff records stored in Firestore (`employees`). Account creation requires trusted Admin SDK custom claims."
    )
  );
  const headerActions = createEl("div", "sm-emp-actions");
  const refreshBtn = createEl("button", "btn btn-secondary btn-sm", "Refresh");
  refreshBtn.type = "button";
  refreshBtn.addEventListener("click", () => state.onRefresh?.(true));

  const addBtn = createEl("button", "btn btn-primary btn-sm", "Add New Employee");
  addBtn.type = "button";
  addBtn.id = "sm-open-add-employee-btn";
  addBtn.addEventListener("click", () => openAddEmployeeDialog());
  headerActions.append(refreshBtn, addBtn);
  header.append(headerInfo, headerActions);

  // Summary metrics
  const facts = createEl("div", "sm-module-facts");
  [
    ["Total Employees", loading ? "..." : employeesCol?.ok ? String(employees.length) : "Unavailable"],
    ["Chefs", loading ? "..." : employeesCol?.ok ? String(chefCount) : "Unavailable"],
    ["Cashiers", loading ? "..." : employeesCol?.ok ? String(cashierCount) : "Unavailable"],
    ["Active Accounts", loading ? "..." : employeesCol?.ok ? String(activeCount) : "Unavailable"],
  ].forEach(([label, val]) => {
    const box = createEl("div", "sm-module-fact");
    box.append(createEl("span", "", label), createEl("strong", "", val));
    facts.append(box);
  });

  // Honest backend provisioning banner
  const backendNotice = createEl("div", "form-banner");
  backendNotice.dataset.state = "warning";
  backendNotice.textContent =
    "Backend Provisioning Pending: Creating new Firebase Authentication accounts, assigning Chef/Cashier custom claims, and dispatching password-setup links require a deployed Firebase Admin SDK Cloud Function. Editing and activating/deactivating existing `employees/{uid}` records works directly via Cloud Firestore once security rules are published.";

  // Search and Role/Status Filters
  const toolbar = createEl("div", "sm-emp-toolbar");
  const searchInput = createEl("input", "input-control");
  searchInput.type = "search";
  searchInput.id = "sm-emp-search";
  searchInput.placeholder = "Search Employee ID, name, email, or mobile...";
  searchInput.setAttribute("aria-label", "Search employees");
  searchInput.value = state.search;

  const roleSelect = createEl("select", "select-control");
  roleSelect.id = "sm-emp-role-filter";
  roleSelect.setAttribute("aria-label", "Filter employees by role");
  [
    ["all", "All Roles"],
    ["chef", "Chef"],
    ["cashier", "Cashier"],
  ].forEach(([val, label]) => {
    const opt = createEl("option", "", label);
    opt.value = val;
    roleSelect.append(opt);
  });
  roleSelect.value = state.role;

  const statusSelect = createEl("select", "select-control");
  statusSelect.id = "sm-emp-status-filter";
  statusSelect.setAttribute("aria-label", "Filter employees by status");
  [
    ["all", "All Statuses"],
    ["active", "Active Only"],
    ["inactive", "Inactive Only"],
  ].forEach(([val, label]) => {
    const opt = createEl("option", "", label);
    opt.value = val;
    statusSelect.append(opt);
  });
  statusSelect.value = state.status;

  toolbar.append(searchInput, roleSelect, statusSelect);

  const tableMount = createEl("div");

  const renderTable = () => {
    if (loading) {
      tableMount.replaceChildren(createEl("p", "hint", "Loading employee directory from Cloud Firestore..."));
      return;
    }

    if (!employeesCol?.ok) {
      const errBox = createEl("div", "sm-chart-empty");
      errBox.append(
        createEl("strong", "", "Unable to Load Employees"),
        createEl("span", "", employeesCol?.error?.message || "Firestore read permission required.")
      );
      tableMount.replaceChildren(errBox);
      return;
    }

    const filtered = filterEmployees(employees, state);
    if (filtered.length === 0) {
      const emptyBox = createEl("div", "sm-chart-empty");
      emptyBox.append(
        createEl("strong", "", employees.length === 0 ? "No Employees Registered Yet" : "No Matching Employees"),
        createEl(
          "span",
          "",
          employees.length === 0
            ? "No employee documents exist in Cloud Firestore (`employees`). Use 'Add New Employee' to validate a Chef or Cashier onboarding request."
            : "Adjust your search query or role/status filters to view staff records."
        )
      );
      tableMount.replaceChildren(emptyBox);
      return;
    }

    const wrapper = createEl("div", "table-wrapper");
    wrapper.tabIndex = 0;
    wrapper.setAttribute("role", "region");
    wrapper.setAttribute("aria-label", "CafeOrbit Staff Directory");

    const table = createEl("table", "orbit-table");
    table.append(createEl("caption", "", `Employees (${filtered.length} of ${employees.length})`));

    const thead = createEl("thead");
    const headRow = createEl("tr");
    ["Employee ID", "Employee Name", "Email", "Mobile Number", "Role", "Joining Date", "Account Status", "Actions"].forEach((col) => {
      const th = createEl("th", "", col);
      th.scope = "col";
      headRow.append(th);
    });
    thead.append(headRow);

    const tbody = createEl("tbody");
    filtered.forEach((emp) => {
      const uid = emp.uid || emp.id;
      const isActive = emp.isActive !== false;
      const tr = createEl("tr");

      const idTh = createEl("th", "", emp.employeeId || uid?.slice(0, 8) || "—");
      idTh.scope = "row";

      const nameTd = createEl("td");
      nameTd.dataset.label = "Employee Name";
      const person = createEl("div", "sm-emp-person");
      person.append(buildAvatarNode(emp), createEl("span", "", emp.fullName || "Unnamed Staff"));
      nameTd.append(person);

      const emailTd = createEl("td", "", emp.email || "—");
      emailTd.dataset.label = "Email";

      const phoneTd = createEl("td", "", emp.phone || "—");
      phoneTd.dataset.label = "Mobile Number";

      const roleTd = createEl("td");
      roleTd.dataset.label = "Role";
      const roleLabel = EMPLOYEE_ROLE_LABELS[emp.role] || emp.role || "Staff";
      roleTd.append(
        createEl("span", emp.role === "chef" ? "badge badge-coffee" : "badge badge-gold", roleLabel)
      );

      const dateTd = createEl("td", "", emp.joiningDate || "—");
      dateTd.dataset.label = "Joining Date";

      const statusTd = createEl("td");
      statusTd.dataset.label = "Account Status";
      statusTd.append(
        createEl("span", isActive ? "badge badge-success" : "badge badge-neutral", isActive ? "Active" : "Inactive")
      );

      const actionsTd = createEl("td");
      actionsTd.dataset.label = "Actions";
      const actionWrap = createEl("div", "sm-emp-actions");

      const viewBtn = createEl("button", "btn btn-ghost btn-sm", "View");
      viewBtn.type = "button";
      viewBtn.addEventListener("click", () => openProfileDialog(emp, state));

      const editBtn = createEl("button", "btn btn-secondary btn-sm", "Edit");
      editBtn.type = "button";
      editBtn.addEventListener("click", () => openEditEmployeeDialog(emp));

      const toggleBtn = createEl(
        "button",
        "btn btn-secondary btn-sm",
        isActive ? "Deactivate" : "Activate"
      );
      toggleBtn.type = "button";
      toggleBtn.addEventListener("click", async () => {
        toggleBtn.disabled = true;
        try {
          await setEmployeeActiveStatus(uid, !isActive);
          showToast({
            title: isActive ? "Employee Deactivated" : "Employee Activated",
            message: `${emp.fullName || emp.employeeId} is now ${!isActive ? "Active" : "Inactive"}.`,
            variant: "success",
          });
          await state.onRefresh?.(false);
        } catch (err) {
          showToast({
            title: "Status Update Blocked",
            message: err?.message || "Unable to update employee status.",
            variant: "error",
          });
        } finally {
          toggleBtn.disabled = false;
        }
      });

      actionWrap.append(viewBtn, editBtn, toggleBtn);
      actionsTd.append(actionWrap);

      tr.append(idTh, nameTd, emailTd, phoneTd, roleTd, dateTd, statusTd, actionsTd);
      tbody.append(tr);
    });

    table.append(thead, tbody);
    wrapper.append(table);
    tableMount.replaceChildren(wrapper);
  };

  searchInput.addEventListener("input", () => {
    state.search = searchInput.value;
    renderTable();
  });
  roleSelect.addEventListener("change", () => {
    state.role = roleSelect.value;
    renderTable();
  });
  statusSelect.addEventListener("change", () => {
    state.status = statusSelect.value;
    renderTable();
  });

  renderTable();
  card.append(header, facts, backendNotice, toolbar, tableMount);
  container.replaceChildren(card);
}

function openAddEmployeeDialog() {
  const dialog = document.getElementById("sm-employee-add-dialog");
  const form = document.getElementById("sm-emp-add-form");
  const banner = document.getElementById("sm-emp-add-banner");
  const preview = document.getElementById("sm-emp-payload-preview");
  if (!dialog || !form) return;

  form.reset();
  const dateInput = document.getElementById("emp-add-date");
  if (dateInput && !dateInput.value) {
    dateInput.value = new Date().toISOString().slice(0, 10);
  }
  showDialogBanner(banner, "", "");
  if (preview) {
    preview.hidden = true;
    preview.textContent = "";
  }
  dialog.showModal();
}

function openProfileDialog(emp, state) {
  const dialog = document.getElementById("sm-employee-profile-dialog");
  const body = document.getElementById("sm-emp-profile-body");
  if (!dialog || !body) return;

  const uid = emp.uid || emp.id || "—";
  const isActive = emp.isActive !== false;
  const roleLabel = EMPLOYEE_ROLE_LABELS[emp.role] || emp.role || "Staff";

  const hero = createEl("div", "sm-emp-profile-hero");
  const heroText = createEl("div");
  heroText.append(
    createEl("h3", "", emp.fullName || "CafeOrbit Employee"),
    createEl("p", "hint", `${roleLabel} · ID ${emp.employeeId || "—"}`),
    createEl("span", isActive ? "badge badge-success" : "badge badge-neutral", isActive ? "Active Account" : "Inactive Account")
  );
  hero.append(buildAvatarNode(emp, "sm-emp-profile-photo"), heroText);

  const grid = createEl("div", "sm-emp-profile-grid");
  [
    ["Employee ID", emp.employeeId || "—"],
    ["Verified Role", roleLabel],
    ["Email Address", emp.email || "—"],
    ["Mobile Number", emp.phone || "—"],
    ["Joining Date", emp.joiningDate || "—"],
    ["Account Status", isActive ? "Active" : "Inactive"],
    ["Firebase Auth UID", uid],
    ["Password Setup Status", emp.invitationStatus || "Invite Managed by Admin SDK"],
  ].forEach(([label, value]) => {
    const item = createEl("div", "sm-module-fact");
    item.append(createEl("span", "", label), createEl("strong", "", value));
    grid.append(item);
  });

  const actions = createEl("div", "dialog-actions");
  const editBtn = createEl("button", "btn btn-secondary btn-sm", "Edit Details");
  editBtn.type = "button";
  editBtn.addEventListener("click", () => {
    dialog.close();
    openEditEmployeeDialog(emp);
  });

  const toggleBtn = createEl(
    "button",
    "btn btn-primary btn-sm",
    isActive ? "Deactivate Employee" : "Activate Employee"
  );
  toggleBtn.type = "button";
  toggleBtn.addEventListener("click", async () => {
    toggleBtn.disabled = true;
    try {
      await setEmployeeActiveStatus(uid, !isActive);
      dialog.close();
      showToast({
        title: isActive ? "Employee Deactivated" : "Employee Activated",
        message: `${emp.fullName || emp.employeeId} status updated in Firestore.`,
        variant: "success",
      });
      await state.onRefresh?.(false);
    } catch (err) {
      showToast({
        title: "Update Failed",
        message: err?.message || "Unable to update employee status.",
        variant: "error",
      });
    } finally {
      toggleBtn.disabled = false;
    }
  });

  const closeBtn = createEl("button", "btn btn-ghost btn-sm", "Close");
  closeBtn.type = "button";
  closeBtn.addEventListener("click", () => dialog.close());

  actions.append(closeBtn, editBtn, toggleBtn);
  body.replaceChildren(hero, grid, actions);
  dialog.showModal();
}

function openEditEmployeeDialog(emp) {
  const dialog = document.getElementById("sm-employee-edit-dialog");
  const form = document.getElementById("sm-emp-edit-form");
  const banner = document.getElementById("sm-emp-edit-banner");
  if (!dialog || !form) return;

  form.reset();
  showDialogBanner(banner, "", "");
  document.getElementById("emp-edit-uid").value = emp.uid || emp.id || "";
  document.getElementById("emp-edit-name").value = emp.fullName || "";
  document.getElementById("emp-edit-id").value = emp.employeeId || "";
  document.getElementById("emp-edit-email").value = emp.email || "";
  document.getElementById("emp-edit-role").value = EMPLOYEE_ROLE_LABELS[emp.role] || emp.role || "";
  document.getElementById("emp-edit-phone").value = emp.phone || "";
  document.getElementById("emp-edit-date").value = emp.joiningDate || "";
  document.getElementById("emp-edit-status").value = emp.isActive !== false ? "active" : "inactive";
  dialog.dataset.existingPhotoUrl = emp.photoURL || "";
  dialog.showModal();
}

function bindEmployeeDialogsOnce(sharedState) {
  const addDialog = document.getElementById("sm-employee-add-dialog");
  if (!addDialog || addDialog.dataset.bound === "true") return;
  addDialog.dataset.bound = "true";

  document.querySelectorAll("[data-close-emp-dialog]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById(btn.dataset.closeEmpDialog)?.close();
    });
  });

  const addForm = document.getElementById("sm-emp-add-form");
  const addBanner = document.getElementById("sm-emp-add-banner");
  const payloadPreview = document.getElementById("sm-emp-payload-preview");
  const addSubmit = document.getElementById("sm-emp-add-submit");

  if (addForm) {
    attachFieldValidators(addForm);
    addForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (addSubmit?.disabled) return;
      if (payloadPreview) {
        payloadPreview.hidden = true;
        payloadPreview.textContent = "";
      }

      if (!validateFormAndFocus(addForm)) {
        showDialogBanner(addBanner, "error", "Please complete all required employee fields accurately.");
        return;
      }

      const photoInput = document.getElementById("emp-add-photo");
      const draft = {
        fullName: addForm.fullName.value,
        email: addForm.email.value,
        phone: addForm.phone.value,
        employeeId: addForm.employeeId.value,
        role: addForm.role.value,
        joiningDate: addForm.joiningDate.value,
        invitationStatus: addForm.invitationStatus.value,
        isActive: addForm.isActive.value === "active",
        photoFile: photoInput?.files?.[0] || null,
      };

      if (addSubmit) addSubmit.disabled = true;
      try {
        const result = await submitEmployeeOnboarding(draft, sharedState.latestEmployees);
        if (result.pendingBackend) {
          showDialogBanner(addBanner, "warning", result.message);
          if (payloadPreview) {
            payloadPreview.hidden = false;
            payloadPreview.textContent = `Pending Admin SDK Payload (no password stored):\n${JSON.stringify(result.payload, null, 2)}`;
          }
          showToast({
            title: "Admin Backend Pending",
            message: "Employee input validated. Deploy trusted Admin SDK endpoint to provision Auth + custom claims.",
            variant: "warning",
          });
        } else {
          addDialog.close();
          showToast({
            title: "Employee Onboarded",
            message: `${draft.fullName} added via trusted backend.`,
            variant: "success",
          });
          await sharedState.onRefresh?.(false);
        }
      } catch (err) {
        showDialogBanner(addBanner, "error", err?.message || "Unable to submit employee onboarding request.");
      } finally {
        if (addSubmit) addSubmit.disabled = false;
      }
    });
  }

  const editDialog = document.getElementById("sm-employee-edit-dialog");
  const editForm = document.getElementById("sm-emp-edit-form");
  const editBanner = document.getElementById("sm-emp-edit-banner");
  const editSubmit = document.getElementById("sm-emp-edit-submit");

  if (editForm && editDialog) {
    attachFieldValidators(editForm);
    editForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (editSubmit?.disabled) return;

      if (!validateFormAndFocus(editForm)) {
        showDialogBanner(editBanner, "error", "Please correct highlighted fields before saving.");
        return;
      }

      const uid = editForm.uid.value;
      const photoInput = document.getElementById("emp-edit-photo");
      const updates = {
        fullName: editForm.fullName.value,
        employeeId: editForm.employeeId.value,
        phone: editForm.phone.value,
        joiningDate: editForm.joiningDate.value,
        isActive: editForm.isActive.value === "active",
        existingPhotoURL: editDialog.dataset.existingPhotoUrl || null,
        photoFile: photoInput?.files?.[0] || null,
      };

      if (editSubmit) editSubmit.disabled = true;
      try {
        await updateEmployeeRecord(uid, updates, sharedState.latestEmployees);
        editDialog.close();
        showToast({
          title: "Employee Updated",
          message: `Saved Firestore updates for ${updates.fullName}.`,
          variant: "success",
        });
        await sharedState.onRefresh?.(false);
      } catch (err) {
        showDialogBanner(editBanner, "error", err?.message || "Unable to update employee record.");
      } finally {
        if (editSubmit) editSubmit.disabled = false;
      }
    });
  }
}
