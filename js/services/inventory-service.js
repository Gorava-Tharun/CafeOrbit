import { getFirebaseServices } from "./firebase.js";
import { COLLECTIONS } from "./firestore-service.js";
import { getVerifiedSession } from "./auth-service.js";
import { triggerVerifiedEventNotification } from "./notification-service.js";
import { USER_ROLES } from "../utils/constants.js";
import {
  validateInventoryItemDraft,
  validateStockMovementDraft,
} from "../utils/inventory-validation.js";

async function assertSuperMasterSession() {
  const session = await getVerifiedSession(true);
  if (
    !session?.isVerified ||
    !session.hasVerifiedClaim ||
    session.role !== USER_ROLES.SUPER_MASTER
  ) {
    const err = new Error(
      "Only an authenticated Super Master with verified custom claims can manage CafeOrbit inventory."
    );
    err.code = "cafeorbit/unauthorized-super-master";
    throw err;
  }
  return session;
}

/**
 * Creates a new inventory item (recording opening stock transaction if qty > 0)
 * or updates non-quantity metadata of an existing item in `inventory/{itemId}`.
 * Quantity changes after creation must flow through `recordStockMovement()`.
 */
export async function saveInventoryItemRecord(
  draft,
  { existingItems = [], mode = "create", currentId = null } = {}
) {
  const session = await assertSuperMasterSession();
  const validation = validateInventoryItemDraft(draft, existingItems, { mode, currentId });
  if (!validation.valid) {
    const err = new Error(Object.values(validation.errors)[0] || "Invalid inventory item fields.");
    err.code = "cafeorbit/validation-error";
    err.fieldErrors = validation.errors;
    throw err;
  }

  const { db, sdk } = await getFirebaseServices();
  const { doc, collection, runTransaction, updateDoc, serverTimestamp } = sdk.firestore;
  const data = validation.sanitized;
  const itemRef = doc(db, COLLECTIONS.INVENTORY, data.itemId);

  if (mode === "edit") {
    const patch = {
      name: data.name,
      sku: data.sku,
      category: data.category,
      unit: data.unit,
      minStockQuantity: data.minStockQuantity,
      purchasePrice: data.purchasePrice,
      supplierRef: data.supplierRef,
      expiryDate: data.expiryDate,
      updatedAt: serverTimestamp(),
    };
    await updateDoc(itemRef, patch);
    return { id: data.itemId, ...patch };
  }

  const recordedBy = session.profile?.fullName || session.user.email || "Super Master";

  await runTransaction(db, async (tx) => {
    const existingSnap = await tx.get(itemRef);
    if (existingSnap.exists()) {
      const err = new Error(`An inventory item with ID "${data.itemId}" already exists.`);
      err.code = "cafeorbit/duplicate-inventory";
      throw err;
    }

    const record = {
      itemId: data.itemId,
      name: data.name,
      sku: data.sku,
      category: data.category,
      unit: data.unit,
      currentQuantity: data.currentQuantity,
      minStockQuantity: data.minStockQuantity,
      purchasePrice: data.purchasePrice,
      supplierRef: data.supplierRef,
      expiryDate: data.expiryDate,
      isArchived: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    tx.set(itemRef, record);

    if (data.currentQuantity > 0) {
      const txRef = doc(collection(db, COLLECTIONS.INVENTORY_TRANSACTIONS));
      tx.set(txRef, {
        transactionId: txRef.id,
        itemId: data.itemId,
        itemName: data.name,
        sku: data.sku,
        unit: data.unit,
        type: "stock_in",
        quantityChanged: data.currentQuantity,
        previousQuantity: 0,
        newQuantity: data.currentQuantity,
        purchaseCost: Number((data.currentQuantity * data.purchasePrice).toFixed(2)),
        reason: "Opening stock balance",
        recordedBy,
        recordedByUid: session.user.uid,
        createdAt: serverTimestamp(),
      });
    }
  });

  return { id: data.itemId, itemId: data.itemId };
}

/**
 * Atomically executes Stock In or Stock Out via Firestore `runTransaction`
 * and appends an audit record in `inventoryTransactions`.
 */
export async function recordStockMovement(itemId, input) {
  const session = await assertSuperMasterSession();
  const { db, sdk } = await getFirebaseServices();
  const { doc, collection, runTransaction, serverTimestamp } = sdk.firestore;
  const itemRef = doc(db, COLLECTIONS.INVENTORY, itemId);
  const txRef = doc(collection(db, COLLECTIONS.INVENTORY_TRANSACTIONS));
  const recordedBy = session.profile?.fullName || session.user.email || "Super Master";
  let minStockThreshold = 0;

  const txRecord = await runTransaction(db, async (tx) => {
    const snap = await tx.get(itemRef);
    if (!snap.exists()) {
      const err = new Error("Inventory item no longer exists in Firestore.");
      err.code = "cafeorbit/not-found";
      throw err;
    }

    const currentItem = { id: snap.id, ...snap.data() };
    minStockThreshold = Number(currentItem.minStockQuantity) || 0;
    const check = validateStockMovementDraft(currentItem, input);
    if (!check.valid) {
      const err = new Error(Object.values(check.errors)[0] || "Invalid stock movement request.");
      err.code = "cafeorbit/validation-error";
      err.fieldErrors = check.errors;
      throw err;
    }

    const { preview } = check;
    tx.update(itemRef, {
      currentQuantity: preview.newQuantity,
      updatedAt: serverTimestamp(),
    });

    const record = {
      transactionId: txRef.id,
      itemId: snap.id,
      itemName: currentItem.name || snap.id,
      sku: currentItem.sku || snap.id,
      unit: currentItem.unit || "pieces",
      type: preview.type,
      quantityChanged: preview.quantity,
      previousQuantity: preview.previousQuantity,
      newQuantity: preview.newQuantity,
      purchaseCost: preview.purchaseCost,
      reason: preview.reason,
      recordedBy,
      recordedByUid: session.user.uid,
      createdAt: serverTimestamp(),
    };
    tx.set(txRef, record);
    return record;
  });

  if (txRecord.newQuantity <= minStockThreshold) {
    triggerVerifiedEventNotification("low_inventory", {
      itemId: txRecord.itemId,
      name: txRecord.itemName,
      currentQuantity: txRecord.newQuantity,
      unit: txRecord.unit,
      minStockQuantity: minStockThreshold,
    }).catch(() => {});
  }
  return txRecord;
}

export async function archiveInventoryItemRecord(itemId, archived = true) {
  await assertSuperMasterSession();
  const { db, sdk } = await getFirebaseServices();
  const { doc, updateDoc, serverTimestamp } = sdk.firestore;
  await updateDoc(doc(db, COLLECTIONS.INVENTORY, itemId), {
    isArchived: Boolean(archived),
    updatedAt: serverTimestamp(),
  });
}
