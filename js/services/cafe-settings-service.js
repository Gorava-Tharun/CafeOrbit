import { getFirebaseServices, isFirebaseConfigured } from "./firebase.js";
import { COLLECTIONS } from "./firestore-service.js";
import { getVerifiedSession } from "./auth-service.js";
import { USER_ROLES } from "../utils/constants.js";
import {
  MAX_CATALOG_IMAGE_BYTES,
  STORAGE_PATHS,
  uploadCafeImage,
} from "./storage-service.js";
import {
  CHECKOUT_SETTINGS_DOC_ID,
  PUBLIC_SETTINGS_DOC_ID,
  SETTINGS_DOC_ID,
  emptyCafeSettingsTemplate,
  extractCustomerCheckoutPricing,
  extractPublicDisplaySettings,
  normalizeCafeSettingsRecord,
  validateCafeSettingsDraft,
} from "../utils/cafe-settings-validation.js";

async function assertSuperMasterSession() {
  const session = await getVerifiedSession(true);
  if (
    !session?.isVerified ||
    !session.hasVerifiedClaim ||
    session.role !== USER_ROLES.SUPER_MASTER
  ) {
    const err = new Error(
      "Only an authenticated Super Master with verified custom claims can modify Cafe Settings."
    );
    err.code = "cafeorbit/unauthorized-super-master";
    throw err;
  }
  return session;
}

/**
 * Uploads a validated cafe logo file to Firebase Storage (`/branding/*`).
 */
export async function uploadCafeLogoFile(file) {
  await assertSuperMasterSession();
  return uploadCafeImage(file, STORAGE_PATHS.CAFE_BRANDING, MAX_CATALOG_IMAGE_BYTES);
}

/**
 * Validates and saves full Cafe Settings to `cafeSettings/default` while
 * publishing only public-safe display settings to `cafeSettings/public`.
 */
export async function saveCafeSettingsRecord(draft) {
  const session = await assertSuperMasterSession();
  const validation = validateCafeSettingsDraft(draft);
  if (!validation.valid) {
    const err = new Error(Object.values(validation.errors)[0] || "Invalid cafe settings input.");
    err.code = "cafeorbit/validation-error";
    err.fieldErrors = validation.errors;
    throw err;
  }

  const { db, sdk } = await getFirebaseServices();
  const { doc, serverTimestamp, writeBatch } = sdk.firestore;
  const actorName = session.profile?.fullName || session.user.email || "Super Master";

  const fullRef = doc(db, COLLECTIONS.CAFE_SETTINGS, SETTINGS_DOC_ID);
  const publicRef = doc(db, COLLECTIONS.CAFE_SETTINGS, PUBLIC_SETTINGS_DOC_ID);
  const checkoutRef = doc(db, COLLECTIONS.CAFE_SETTINGS, CHECKOUT_SETTINGS_DOC_ID);

  const fullPayload = {
    ...validation.sanitized,
    updatedBy: actorName,
    updatedByUid: session.user.uid,
    updatedAt: serverTimestamp(),
  };

  const publicPayload = {
    ...extractPublicDisplaySettings(validation.sanitized),
    updatedAt: serverTimestamp(),
  };

  const checkoutPayload = {
    ...extractCustomerCheckoutPricing(validation.sanitized),
    updatedAt: serverTimestamp(),
  };

  const batch = writeBatch(db);
  batch.set(fullRef, fullPayload, { merge: true });
  batch.set(publicRef, publicPayload, { merge: true });
  batch.set(checkoutRef, checkoutPayload, { merge: true });
  await batch.commit();

  return normalizeCafeSettingsRecord(
    {
      ...fullPayload,
      id: SETTINGS_DOC_ID,
      updatedAt: new Date(),
    },
    { hasSavedRecord: true }
  );
}

/**
 * Loads only safe public display settings (`cafeSettings/public`) for customer storefront pages.
 */
export async function loadPublicDisplaySettings() {
  if (!isFirebaseConfigured()) {
    return emptyCafeSettingsTemplate();
  }
  try {
    const { db, sdk } = await getFirebaseServices();
    const { doc, getDoc } = sdk.firestore;
    const snap = await getDoc(doc(db, COLLECTIONS.CAFE_SETTINGS, PUBLIC_SETTINGS_DOC_ID));
    if (!snap.exists()) {
      return emptyCafeSettingsTemplate();
    }
    return normalizeCafeSettingsRecord({ id: snap.id, ...snap.data() }, { hasSavedRecord: true });
  } catch {
    return emptyCafeSettingsTemplate();
  }
}

/**
 * Loads non-sensitive checkout tax and authorized discount configuration
 * (`cafeSettings/checkout`) for signed-in customers.
 */
export async function loadCustomerCheckoutPricing() {
  if (!isFirebaseConfigured()) {
    return emptyCafeSettingsTemplate();
  }
  try {
    const { db, sdk } = await getFirebaseServices();
    const { doc, getDoc } = sdk.firestore;
    const snap = await getDoc(doc(db, COLLECTIONS.CAFE_SETTINGS, CHECKOUT_SETTINGS_DOC_ID));
    if (!snap.exists()) {
      return emptyCafeSettingsTemplate();
    }
    return normalizeCafeSettingsRecord({ id: snap.id, ...snap.data() }, { hasSavedRecord: true });
  } catch {
    return emptyCafeSettingsTemplate();
  }
}

/**
 * Loads full Cafe Settings (`cafeSettings/default`, falling back to `checkout`
 * or another non-public settings doc) for Cashier POS & Billing services.
 */
export async function loadStaffCheckoutSettings() {
  if (!isFirebaseConfigured()) {
    return emptyCafeSettingsTemplate();
  }
  try {
    const { db, sdk } = await getFirebaseServices();
    const { collection, doc, getDoc, getDocs } = sdk.firestore;
    const defaultSnap = await getDoc(doc(db, COLLECTIONS.CAFE_SETTINGS, SETTINGS_DOC_ID));
    if (defaultSnap.exists()) {
      return normalizeCafeSettingsRecord(
        { id: defaultSnap.id, ...defaultSnap.data() },
        { hasSavedRecord: true }
      );
    }

    const settingsSnap = await getDocs(collection(db, COLLECTIONS.CAFE_SETTINGS));
    const checkoutDoc = settingsSnap.docs.find((d) => d.id === CHECKOUT_SETTINGS_DOC_ID);
    const otherDoc = settingsSnap.docs.find((d) => d.id !== PUBLIC_SETTINGS_DOC_ID);
    const fallbackDoc = checkoutDoc || otherDoc || settingsSnap.docs[0];
    if (fallbackDoc) {
      return normalizeCafeSettingsRecord(
        { id: fallbackDoc.id, ...fallbackDoc.data() },
        { hasSavedRecord: true }
      );
    }
    return emptyCafeSettingsTemplate();
  } catch {
    return loadCustomerCheckoutPricing();
  }
}

/**
 * Subscribes cleanly to `cafeSettings/public` updates for storefront hours,
 * brand appearance, and ordering state.
 */
export async function subscribeToPublicDisplaySettings(onUpdate) {
  if (!isFirebaseConfigured()) {
    onUpdate?.(emptyCafeSettingsTemplate());
    return () => {};
  }
  try {
    const { db, sdk } = await getFirebaseServices();
    const { doc, onSnapshot } = sdk.firestore;
    return onSnapshot(
      doc(db, COLLECTIONS.CAFE_SETTINGS, PUBLIC_SETTINGS_DOC_ID),
      (snap) => {
        if (!snap.exists()) {
          onUpdate?.(emptyCafeSettingsTemplate());
          return;
        }
        onUpdate?.(
          normalizeCafeSettingsRecord({ id: snap.id, ...snap.data() }, { hasSavedRecord: true })
        );
      },
      () => {
        onUpdate?.(emptyCafeSettingsTemplate());
      }
    );
  } catch {
    onUpdate?.(emptyCafeSettingsTemplate());
    return () => {};
  }
}
