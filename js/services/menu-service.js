import { getFirebaseServices, isFirebaseConfigured } from "./firebase.js";
import { COLLECTIONS } from "./firestore-service.js";
import { getVerifiedSession } from "./auth-service.js";
import { USER_ROLES } from "../utils/constants.js";
import {
  checkCategoryDeletionSafety,
  normalizeCatalogItem,
  normalizeCategoryRecord,
  validateCategoryDraft,
  validateMenuImageFile,
  validateMenuItemDraft,
} from "../utils/menu-validation.js";

async function assertSuperMasterSession() {
  const session = await getVerifiedSession(true);
  if (
    !session?.isVerified ||
    !session.hasVerifiedClaim ||
    session.role !== USER_ROLES.SUPER_MASTER
  ) {
    const err = new Error(
      "Only an authenticated Super Master with verified custom claims can manage categories or menu items."
    );
    err.code = "cafeorbit/unauthorized-super-master";
    throw err;
  }
  return session;
}

export function describeMenuStorageError(err) {
  const code = err?.code || "";
  if (code === "storage/unauthorized") {
    return "Firebase Storage rejected the upload (unauthorized). Ensure `storage.rules` is deployed and your account has the `super_master` custom claim.";
  }
  if (code === "storage/canceled" || code === "storage/unknown" || code === "storage/retry-limit-exceeded") {
    return "Firebase Storage is unavailable or not yet initialized in Firebase Console. You can retry later or supply an asset path / HTTPS image URL.";
  }
  return err?.message || "Failed to upload image to Firebase Storage.";
}

async function uploadImageToStorage(folder, entityId, file) {
  const check = validateMenuImageFile(file);
  if (!check.valid) {
    const err = new Error(check.error);
    err.code = "cafeorbit/invalid-image";
    throw err;
  }
  const { storage, sdk } = await getFirebaseServices();
  if (!storage || !sdk?.storage) {
    const err = new Error("Firebase Storage service is not configured.");
    err.code = "storage/unconfigured";
    throw err;
  }

  const { ref, uploadBytes, getDownloadURL } = sdk.storage;
  const safeName = String(file.name || "image").replace(/[^A-Za-z0-9._-]/g, "_");
  const fileRef = ref(storage, `${folder}/${entityId}/${Date.now()}_${safeName}`);
  try {
    await uploadBytes(fileRef, file, { contentType: file.type });
    return await getDownloadURL(fileRef);
  } catch (err) {
    const wrapped = new Error(describeMenuStorageError(err));
    wrapped.code = err?.code || "storage/upload-failed";
    throw wrapped;
  }
}

/**
 * Subscribes the Customer Homepage to real-time Firestore `categories` and `menu`
 * updates so changes made by Super Master sync automatically.
 */
export async function subscribeToPublicCatalog({ onUpdate, onError }) {
  if (!isFirebaseConfigured()) {
    onError?.({ code: "firebase/not-configured", message: "Firebase is not configured." });
    return () => {};
  }

  const { db, sdk } = await getFirebaseServices();
  const { collection, onSnapshot } = sdk.firestore;

  let categories = [];
  let menuItems = [];
  let catsLoaded = false;
  let menuLoaded = false;
  let catError = null;
  let menuError = null;

  const emit = () => {
    if (menuError) {
      onError?.(menuError);
      return;
    }
    if (!menuLoaded) return;
    const activeCategories = categories
      .map(normalizeCategoryRecord)
      .filter((c) => c.isActive);
    const activeCatMap = new Map(activeCategories.map((c) => [c.categoryId, c]));
    const allCatMap = new Map(categories.map((c) => [c.id || c.categoryId, c]));
    const normalizedItems = menuItems
      .filter((raw) => {
        const cat = allCatMap.get(raw.categoryId);
        // Hide items belonging to an explicitly deactivated category from customer view
        return !cat || cat.isActive !== false;
      })
      .map((raw) => {
        const cat = activeCatMap.get(raw.categoryId) || allCatMap.get(raw.categoryId);
        return normalizeCatalogItem({
          ...raw,
          categoryName: cat?.name || raw.categoryName || "Uncategorized",
        });
      });
    onUpdate?.({
      categories: activeCategories,
      items: normalizedItems,
      catsReady: catsLoaded,
      catError,
    });
  };

  const unsubCats = onSnapshot(
    collection(db, COLLECTIONS.CATEGORIES),
    (snap) => {
      catsLoaded = true;
      catError = null;
      categories = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0) || String(a.name || "").localeCompare(String(b.name || "")));
      emit();
    },
    (err) => {
      catsLoaded = true;
      catError = err;
      emit();
    }
  );

  const unsubMenu = onSnapshot(
    collection(db, COLLECTIONS.MENU),
    (snap) => {
      menuLoaded = true;
      menuError = null;
      menuItems = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      emit();
    },
    (err) => {
      menuLoaded = true;
      menuError = err;
      emit();
    }
  );

  return () => {
    unsubCats();
    unsubMenu();
  };
}

/**
 * Creates or updates a category document in `categories/{categoryId}`.
 */
export async function saveCategoryRecord(
  draft,
  { existingCategories = [], mode = "create", currentId = null } = {}
) {
  await assertSuperMasterSession();
  const validation = validateCategoryDraft(draft, existingCategories, { mode, currentId });
  if (!validation.valid) {
    const err = new Error(Object.values(validation.errors)[0] || "Invalid category fields.");
    err.code = "cafeorbit/validation-error";
    err.fieldErrors = validation.errors;
    throw err;
  }

  const { db, sdk } = await getFirebaseServices();
  const { doc, setDoc, updateDoc, serverTimestamp } = sdk.firestore;
  const { categoryId } = validation.sanitized;

  let imageURL = validation.sanitized.imageURL;
  if (draft?.imageFile) {
    imageURL = await uploadImageToStorage("categories", categoryId, draft.imageFile);
  } else if (!imageURL) {
    imageURL = "assets/images/food-cortado.jpg";
  }

  const docRef = doc(db, COLLECTIONS.CATEGORIES, categoryId);
  if (mode === "edit") {
    const patch = {
      name: validation.sanitized.name,
      description: validation.sanitized.description,
      imageURL,
      displayOrder: validation.sanitized.displayOrder,
      isActive: validation.sanitized.isActive,
      updatedAt: serverTimestamp(),
    };
    await updateDoc(docRef, patch);
    return { id: categoryId, categoryId, ...patch };
  }

  const record = {
    categoryId,
    name: validation.sanitized.name,
    description: validation.sanitized.description,
    imageURL,
    displayOrder: validation.sanitized.displayOrder,
    isActive: validation.sanitized.isActive,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  await setDoc(docRef, record);
  return { id: categoryId, ...record };
}

export async function toggleCategoryActiveStatus(categoryId, isActive) {
  await assertSuperMasterSession();
  const { db, sdk } = await getFirebaseServices();
  const { doc, updateDoc, serverTimestamp } = sdk.firestore;
  await updateDoc(doc(db, COLLECTIONS.CATEGORIES, categoryId), {
    isActive: Boolean(isActive),
    updatedAt: serverTimestamp(),
  });
}

/**
 * Deletes a category document from `categories/{categoryId}` only when no menu items reference it.
 */
export async function deleteCategoryRecord(categoryId, menuItems = []) {
  await assertSuperMasterSession();
  const safety = checkCategoryDeletionSafety(categoryId, menuItems);
  if (!safety.safe) {
    const err = new Error(
      `Cannot delete category while ${safety.referencedCount} menu item(s) still reference it.`
    );
    err.code = "cafeorbit/category-in-use";
    throw err;
  }
  const { db, sdk } = await getFirebaseServices();
  const { doc, deleteDoc } = sdk.firestore;
  await deleteDoc(doc(db, COLLECTIONS.CATEGORIES, categoryId));
}

/**
 * Creates or edits a menu document in `menu/{itemId}` with optional Storage image upload.
 */
export async function saveMenuItemRecord(
  draft,
  { categories = [], existingItems = [], mode = "create", currentId = null } = {}
) {
  await assertSuperMasterSession();
  const validation = validateMenuItemDraft(draft, {
    categories,
    existingItems,
    mode,
    currentId,
  });
  if (!validation.valid) {
    const err = new Error(Object.values(validation.errors)[0] || "Invalid menu item fields.");
    err.code = "cafeorbit/validation-error";
    err.fieldErrors = validation.errors;
    throw err;
  }

  const { db, sdk } = await getFirebaseServices();
  const { doc, setDoc, updateDoc, serverTimestamp } = sdk.firestore;
  const data = validation.sanitized;

  let imageURL = data.imageURL;
  if (draft?.imageFile) {
    imageURL = await uploadImageToStorage("menu", data.itemId, draft.imageFile);
  }

  const docRef = doc(db, COLLECTIONS.MENU, data.itemId);
  if (mode === "edit") {
    const patch = {
      name: data.name,
      description: data.description,
      categoryId: data.categoryId,
      categoryName: data.categoryName,
      imageURL,
      price: data.price,
      discountPrice: data.discountPrice,
      foodType: data.foodType,
      preparationTime: data.preparationTime,
      isAvailable: data.isAvailable,
      isFeatured: data.isFeatured,
      isBestseller: data.isBestseller,
      variants: data.variants,
      variantPriceMap: data.variantPriceMap,
      updatedAt: serverTimestamp(),
    };
    await updateDoc(docRef, patch);
    return { id: data.itemId, itemId: data.itemId, ...patch };
  }

  const record = {
    itemId: data.itemId,
    name: data.name,
    description: data.description,
    categoryId: data.categoryId,
    categoryName: data.categoryName,
    imageURL,
    price: data.price,
    discountPrice: data.discountPrice,
    foodType: data.foodType,
    preparationTime: data.preparationTime,
    isAvailable: data.isAvailable,
    isFeatured: data.isFeatured,
    isBestseller: data.isBestseller,
    variants: data.variants,
    variantPriceMap: data.variantPriceMap,
    isArchived: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  await setDoc(docRef, record);
  return { id: data.itemId, ...record };
}

export async function toggleMenuItemAvailability(itemId, isAvailable) {
  await assertSuperMasterSession();
  const { db, sdk } = await getFirebaseServices();
  const { doc, updateDoc, serverTimestamp } = sdk.firestore;
  await updateDoc(doc(db, COLLECTIONS.MENU, itemId), {
    isAvailable: Boolean(isAvailable),
    updatedAt: serverTimestamp(),
  });
}

export async function archiveMenuItemRecord(itemId, archived = true) {
  await assertSuperMasterSession();
  const { db, sdk } = await getFirebaseServices();
  const { doc, updateDoc, serverTimestamp } = sdk.firestore;
  await updateDoc(doc(db, COLLECTIONS.MENU, itemId), {
    isArchived: Boolean(archived),
    ...(archived ? { isAvailable: false } : {}),
    updatedAt: serverTimestamp(),
  });
}

export async function deleteMenuItemRecord(itemId) {
  await assertSuperMasterSession();
  const { db, sdk } = await getFirebaseServices();
  const { doc, deleteDoc } = sdk.firestore;
  await deleteDoc(doc(db, COLLECTIONS.MENU, itemId));
}
