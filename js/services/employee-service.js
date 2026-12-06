import { getFirebaseServices } from "./firebase.js";
import { COLLECTIONS } from "./firestore-service.js";
import { getVerifiedSession } from "./auth-service.js";
import { USER_ROLES } from "../utils/constants.js";
import {
  validateEmployeeDraft,
  validateEmployeePhotoFile,
} from "../utils/employee-validation.js";

/**
 * Trusted Firebase Admin SDK / Cloud Function endpoint for secure employee provisioning.
 * Left null until backend Cloud Functions are explicitly approved and deployed.
 * Employee Auth creation and custom claim (`chef` / `cashier`) assignment must never
 * occur directly in browser code.
 */
export const EMPLOYEE_PROVISIONING_BACKEND_URL = null;

async function assertSuperMasterSession() {
  const session = await getVerifiedSession(true);
  if (
    !session?.isVerified ||
    !session.hasVerifiedClaim ||
    session.role !== USER_ROLES.SUPER_MASTER
  ) {
    const err = new Error(
      "Only an authenticated Super Master with verified custom claims can perform employee management actions."
    );
    err.code = "cafeorbit/unauthorized-super-master";
    throw err;
  }
  return session;
}

/**
 * Validates and submits a new employee provisioning request to the trusted backend.
 * Never simulates account creation, assigns default passwords, or stores passwords.
 */
export async function submitEmployeeOnboarding(draft, existingEmployees = []) {
  const session = await assertSuperMasterSession();
  const validation = validateEmployeeDraft(draft, existingEmployees, { mode: "create" });
  if (!validation.valid) {
    const err = new Error(Object.values(validation.errors)[0] || "Please fix highlighted employee fields.");
    err.code = "cafeorbit/validation-error";
    err.fieldErrors = validation.errors;
    throw err;
  }

  const payload = {
    ...validation.sanitized,
    hasPendingPhoto: Boolean(draft?.photoFile),
    requestedByUid: session.user.uid,
  };

  if (!EMPLOYEE_PROVISIONING_BACKEND_URL) {
    return {
      provisioned: false,
      pendingBackend: true,
      payload,
      message:
        "Validated employee details, but trusted Firebase Admin SDK backend provisioning is not deployed yet. No Firebase Auth account or Firestore employee document was created.",
    };
  }

  const idToken = await session.user.getIdToken(true);
  const response = await fetch(EMPLOYEE_PROVISIONING_BACKEND_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    const err = new Error(errBody.error || "Trusted backend employee provisioning failed.");
    err.code = errBody.code || "cafeorbit/backend-provisioning-failed";
    throw err;
  }

  const created = await response.json();
  return { provisioned: true, pendingBackend: false, data: created };
}

/**
 * Uploads an optional employee photograph to Firebase Storage under
 * `/profiles/employees/{uid}/...` matching `storage.rules`.
 */
export async function uploadEmployeeProfilePhoto(uid, file) {
  await assertSuperMasterSession();
  const check = validateEmployeePhotoFile(file);
  if (!check.valid) {
    const err = new Error(check.error);
    err.code = "cafeorbit/invalid-photo";
    throw err;
  }

  const { storage, sdk } = await getFirebaseServices();
  const { ref, uploadBytes, getDownloadURL } = sdk.storage;
  const safeName = String(file.name || "avatar").replace(/[^A-Za-z0-9._-]/g, "_");
  const storageRef = ref(storage, `profiles/employees/${uid}/${Date.now()}_${safeName}`);
  await uploadBytes(storageRef, file, { contentType: file.type });
  return getDownloadURL(storageRef);
}

/**
 * Updates editable profile metadata for an existing `employees/{uid}` record.
 * Privileged role (`chef`/`cashier`) updates remain bound to Admin SDK custom claims.
 */
export async function updateEmployeeRecord(uid, updates, existingEmployees = []) {
  await assertSuperMasterSession();
  const validation = validateEmployeeDraft(updates, existingEmployees, {
    mode: "edit",
    currentUid: uid,
  });
  if (!validation.valid) {
    const err = new Error(Object.values(validation.errors)[0] || "Invalid employee update fields.");
    err.code = "cafeorbit/validation-error";
    err.fieldErrors = validation.errors;
    throw err;
  }

  const { db, sdk } = await getFirebaseServices();
  const { doc, updateDoc, serverTimestamp } = sdk.firestore;

  let photoURL = updates.existingPhotoURL || null;
  if (updates.photoFile) {
    photoURL = await uploadEmployeeProfilePhoto(uid, updates.photoFile);
  }

  const docPatch = {
    fullName: validation.sanitized.fullName,
    phone: validation.sanitized.phone,
    employeeId: validation.sanitized.employeeId,
    joiningDate: validation.sanitized.joiningDate,
    isActive: validation.sanitized.isActive,
    ...(photoURL !== undefined ? { photoURL } : {}),
    updatedAt: serverTimestamp(),
  };

  await updateDoc(doc(db, COLLECTIONS.EMPLOYEES, uid), docPatch);
  return { uid, ...docPatch };
}

/**
 * Activates or deactivates an existing employee document in `employees/{uid}`.
 */
export async function setEmployeeActiveStatus(uid, isActive) {
  await assertSuperMasterSession();
  const { db, sdk } = await getFirebaseServices();
  const { doc, updateDoc, serverTimestamp } = sdk.firestore;
  await updateDoc(doc(db, COLLECTIONS.EMPLOYEES, uid), {
    isActive: Boolean(isActive),
    updatedAt: serverTimestamp(),
  });
}
