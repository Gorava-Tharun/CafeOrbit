import { getFirebaseServices } from "./firebase.js";
import { COLLECTIONS } from "./firestore-service.js";

const COLLECTION_SPECS = Object.freeze([
  { key: "orders", collection: COLLECTIONS.ORDERS, label: "Orders" },
  { key: "users", collection: COLLECTIONS.USERS, label: "Customers & Users" },
  { key: "employees", collection: COLLECTIONS.EMPLOYEES, label: "Employees" },
  { key: "menu", collection: COLLECTIONS.MENU, label: "Menu Items" },
  { key: "categories", collection: COLLECTIONS.CATEGORIES, label: "Categories" },
  { key: "inventory", collection: COLLECTIONS.INVENTORY, label: "Inventory" },
  { key: "inventoryTransactions", collection: COLLECTIONS.INVENTORY_TRANSACTIONS, label: "Inventory Transactions" },
  { key: "suppliers", collection: COLLECTIONS.SUPPLIERS, label: "Suppliers" },
  { key: "bills", collection: COLLECTIONS.BILLS, label: "Billing" },
  { key: "payments", collection: COLLECTIONS.PAYMENTS, label: "Payments" },
  { key: "notifications", collection: COLLECTIONS.NOTIFICATIONS, label: "Notifications" },
  { key: "cafeSettings", collection: COLLECTIONS.CAFE_SETTINGS, label: "Cafe Settings" },
]);

/**
 * Formats Firestore read failures cleanly for the Super Master UI.
 */
export function describeFirestoreError(err) {
  const code = err?.code || "";
  if (code === "permission-denied") {
    return "Missing or insufficient Firestore permissions. Ensure Security Rules are published and your account has the verified super_master custom claim.";
  }
  if (code === "unavailable") {
    return "Cloud Firestore is currently unavailable or offline. Check your connection and retry.";
  }
  if (code === "firebase/not-configured") {
    return "Firebase project configuration is missing.";
  }
  return err?.message || "Unable to load data from Cloud Firestore.";
}

async function fetchCollectionWithTimeout(db, firestoreSdk, collectionName, timeoutMs = 4500) {
  const { collection, getDocs } = firestoreSdk;
  let timerId = null;
  try {
    const snap = await Promise.race([
      getDocs(collection(db, collectionName)),
      new Promise((_, reject) => {
        timerId = setTimeout(() => {
          const err = new Error(`Timed out loading ${collectionName} from Firestore.`);
          err.code = "unavailable";
          reject(err);
        }, timeoutMs);
      }),
    ]);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } finally {
    if (timerId !== null) clearTimeout(timerId);
  }
}

/**
 * Loads live snapshots of all Super Master operational collections from Cloud Firestore.
 * Uses `Promise.allSettled` so one restricted or failing collection reports clearly
 * without masking or fabricating data for other collections.
 */
export async function fetchSuperMasterSnapshot() {
  const { db, sdk } = await getFirebaseServices();
  const settled = await Promise.allSettled(
    COLLECTION_SPECS.map((spec) =>
      fetchCollectionWithTimeout(db, sdk.firestore, spec.collection)
    )
  );

  const collections = {};
  const errors = [];

  COLLECTION_SPECS.forEach((spec, idx) => {
    const outcome = settled[idx];
    if (outcome.status === "fulfilled") {
      collections[spec.key] = {
        ok: true,
        items: outcome.value,
        error: null,
      };
    } else {
      const message = describeFirestoreError(outcome.reason);
      collections[spec.key] = {
        ok: false,
        items: [],
        error: {
          code: outcome.reason?.code || "unknown",
          message,
          label: spec.label,
        },
      };
      errors.push({
        key: spec.key,
        label: spec.label,
        code: outcome.reason?.code || "unknown",
        message,
      });
    }
  });

  return {
    fetchedAt: new Date(),
    collections,
    errors,
  };
}
