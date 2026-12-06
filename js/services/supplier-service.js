import { getFirebaseServices } from "./firebase.js";
import { COLLECTIONS } from "./firestore-service.js";
import { getVerifiedSession } from "./auth-service.js";
import { USER_ROLES } from "../utils/constants.js";
import { validateSupplierDraft } from "../utils/supplier-validation.js";

async function assertSuperMasterSession() {
  const session = await getVerifiedSession(true);
  if (
    !session?.isVerified ||
    !session.hasVerifiedClaim ||
    session.role !== USER_ROLES.SUPER_MASTER
  ) {
    const err = new Error(
      "Only an authenticated Super Master with verified custom claims can manage CafeOrbit suppliers."
    );
    err.code = "cafeorbit/unauthorized-super-master";
    throw err;
  }
  return session;
}

/**
 * Creates or updates a supplier document in `suppliers/{docId}`.
 */
export async function saveSupplierRecord(
  draft,
  { existingSuppliers = [], mode = "create", currentId = null } = {}
) {
  await assertSuperMasterSession();
  const validation = validateSupplierDraft(draft, existingSuppliers, { mode, currentId });
  if (!validation.valid) {
    const err = new Error(Object.values(validation.errors)[0] || "Invalid supplier fields.");
    err.code = "cafeorbit/validation-error";
    err.fieldErrors = validation.errors;
    throw err;
  }

  const { db, sdk } = await getFirebaseServices();
  const { doc, getDoc, setDoc, updateDoc, serverTimestamp } = sdk.firestore;
  const data = validation.sanitized;
  const docRef = doc(db, COLLECTIONS.SUPPLIERS, data.docId);

  if (mode === "edit") {
    const patch = {
      supplierId: data.supplierId,
      name: data.name,
      contactPerson: data.contactPerson,
      phone: data.phone,
      email: data.email,
      address: data.address,
      categories: data.categories,
      gstNumber: data.gstNumber,
      notes: data.notes,
      isActive: data.isActive,
      status: data.isActive ? "active" : "inactive",
      updatedAt: serverTimestamp(),
    };
    await updateDoc(docRef, patch);
    return { id: data.docId, ...patch };
  }

  const existingSnap = await getDoc(docRef);
  if (existingSnap.exists()) {
    const err = new Error(`Supplier "${data.supplierId}" already exists.`);
    err.code = "cafeorbit/duplicate-supplier";
    throw err;
  }

  const record = {
    supplierId: data.supplierId,
    name: data.name,
    contactPerson: data.contactPerson,
    phone: data.phone,
    email: data.email,
    address: data.address,
    categories: data.categories,
    gstNumber: data.gstNumber,
    notes: data.notes,
    isActive: data.isActive,
    status: data.isActive ? "active" : "inactive",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  await setDoc(docRef, record);
  return { id: data.docId, ...record };
}

/**
 * Activates or deactivates an existing supplier document in `suppliers/{docId}`.
 */
export async function setSupplierActiveStatus(docId, isActive) {
  await assertSuperMasterSession();
  const { db, sdk } = await getFirebaseServices();
  const { doc, updateDoc, serverTimestamp } = sdk.firestore;
  const active = Boolean(isActive);
  await updateDoc(doc(db, COLLECTIONS.SUPPLIERS, docId), {
    isActive: active,
    status: active ? "active" : "inactive",
    updatedAt: serverTimestamp(),
  });
}
