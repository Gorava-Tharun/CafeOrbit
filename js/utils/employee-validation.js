import { USER_ROLES } from "./constants.js";
import { validateEmailFormat, validateIndianMobile } from "./validation.js";
import { normalizeIndianPhone } from "../services/firestore-service.js";

/**
 * Allowed operational employee roles managed by Super Master.
 * Customer (`user`) self-registration and `super_master` are never permitted here.
 */
export const EMPLOYEE_ROLES = Object.freeze([USER_ROLES.CHEF, USER_ROLES.CASHIER]);

export const EMPLOYEE_ROLE_LABELS = Object.freeze({
  [USER_ROLES.CHEF]: "Chef",
  [USER_ROLES.CASHIER]: "Cashier",
});

export const INVITATION_STATUS_OPTIONS = Object.freeze([
  { value: "pending_setup_link", label: "Send Firebase Password Setup Link (via Admin Backend)" },
  { value: "invite_queued", label: "Queue Secure Invitation for Admin Dispatch" },
]);

const EMPLOYEE_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{1,23}$/;
const MAX_EMPLOYEE_PHOTO_BYTES = 2 * 1024 * 1024;
const ALLOWED_PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export function validateEmployeeIdFormat(value) {
  return EMPLOYEE_ID_REGEX.test(String(value || "").trim());
}

export function validateEmployeeRole(role) {
  return EMPLOYEE_ROLES.includes(String(role || "").trim());
}

export function validateEmployeePhotoFile(file) {
  if (!file) return { valid: true, error: "" };
  if (!ALLOWED_PHOTO_TYPES.has(file.type)) {
    return { valid: false, error: "Profile picture must be JPEG, PNG, or WebP." };
  }
  if (file.size <= 0 || file.size > MAX_EMPLOYEE_PHOTO_BYTES) {
    return { valid: false, error: "Profile picture must be 2 MB or smaller." };
  }
  return { valid: true, error: "" };
}

/**
 * Validates employee creation or editing inputs against domain & uniqueness rules.
 * Never accepts or retains password strings in employee records.
 */
export function validateEmployeeDraft(
  input,
  existingEmployees = [],
  { mode = "create", currentUid = null } = {}
) {
  const errors = {};
  const fullName = String(input?.fullName || "").trim();
  const email = String(input?.email || "").trim().toLowerCase();
  const rawPhone = String(input?.phone || "").trim();
  const employeeId = String(input?.employeeId || "").trim().toUpperCase();
  const role = String(input?.role || "").trim();
  const joiningDate = String(input?.joiningDate || "").trim();
  const invitationStatus = String(input?.invitationStatus || "pending_setup_link").trim();
  const isActive = input?.isActive !== false && input?.isActive !== "inactive";
  const photoFile = input?.photoFile || null;

  if (fullName.length < 2) {
    errors.fullName = "Full name is required (at least 2 characters).";
  }

  if (mode === "create") {
    if (!email || !validateEmailFormat(email)) {
      errors.email = "Enter a valid work email address (e.g. name@cafeorbit.com).";
    } else {
      const duplicateEmail = existingEmployees.some(
        (emp) =>
          emp.uid !== currentUid &&
          emp.id !== currentUid &&
          String(emp.email || "").trim().toLowerCase() === email
      );
      if (duplicateEmail) {
        errors.email = "An employee with this email address already exists.";
      }
    }
  }

  if (!rawPhone || !validateIndianMobile(rawPhone)) {
    errors.phone = "Enter a valid 10-digit Indian mobile number starting with 6–9.";
  }

  if (!employeeId || !validateEmployeeIdFormat(employeeId)) {
    errors.employeeId = "Employee ID must be 2–24 letters, numbers, hyphens, or underscores (e.g. EMP-101).";
  } else {
    const duplicateId = existingEmployees.some(
      (emp) =>
        emp.uid !== currentUid &&
        emp.id !== currentUid &&
        String(emp.employeeId || "").trim().toUpperCase() === employeeId
    );
    if (duplicateId) {
      errors.employeeId = `Employee ID "${employeeId}" is already assigned to another staff member.`;
    }
  }

  if (mode === "create" && !validateEmployeeRole(role)) {
    errors.role = "Employee role must be either Chef or Cashier.";
  }

  if (!joiningDate || Number.isNaN(new Date(`${joiningDate}T00:00:00Z`).getTime())) {
    errors.joiningDate = "Select a valid joining date.";
  }

  if (mode === "create") {
    const validStatuses = new Set(INVITATION_STATUS_OPTIONS.map((o) => o.value));
    if (!validStatuses.has(invitationStatus)) {
      errors.invitationStatus = "Select a valid password setup / invitation method.";
    }
  }

  if (photoFile) {
    const photoCheck = validateEmployeePhotoFile(photoFile);
    if (!photoCheck.valid) {
      errors.photoFile = photoCheck.error;
    }
  }

  const phone = !errors.phone ? normalizeIndianPhone(rawPhone) : rawPhone;

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    sanitized: {
      fullName,
      ...(mode === "create" ? { email, role, invitationStatus } : {}),
      phone,
      employeeId,
      joiningDate,
      isActive,
    },
  };
}

/**
 * Filters employee records by search text, role (`chef`|`cashier`), and active state.
 */
export function filterEmployees(
  employees = [],
  { search = "", role = "all", status = "all" } = {}
) {
  const query = String(search || "").trim().toLowerCase();
  const roleFilter = String(role || "all").toLowerCase();
  const statusFilter = String(status || "all").toLowerCase();

  return employees.filter((emp) => {
    const empRole = String(emp.role || "").toLowerCase();
    if (roleFilter !== "all" && empRole !== roleFilter) {
      return false;
    }
    const active = emp.isActive !== false;
    if (statusFilter === "active" && !active) return false;
    if (statusFilter === "inactive" && active) return false;

    if (!query) return true;
    const haystack = [
      emp.employeeId,
      emp.fullName,
      emp.email,
      emp.phone,
      empRole,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  });
}
