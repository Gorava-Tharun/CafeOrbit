import { getFirebaseConfig, isFirebaseConfigured } from "./firebase-config.js";

const FIREBASE_SDK_VERSION = "13.4.0";
const FIREBASE_CDN_BASE = `https://www.gstatic.com/firebasejs/${FIREBASE_SDK_VERSION}`;

let cachedServicesPromise = null;

/**
 * Initializes and exports modular Firebase v13.4.0 services
 * (`app`, `auth`, `db`, `storage`, `analytics`) along with SDK namespaces.
 *
 * Throws a structured error with code `firebase/not-configured` if required
 * Firebase Web App credentials are missing.
 */
export async function getFirebaseServices() {
  if (!isFirebaseConfigured()) {
    const err = new Error(
      "Firebase project configuration is missing. Add your Firebase Web App config in js/services/firebase-config.js."
    );
    err.code = "firebase/not-configured";
    throw err;
  }

  if (!cachedServicesPromise) {
    cachedServicesPromise = (async () => {
      const [appMod, authMod, firestoreMod, storageMod] = await Promise.all([
        import(`${FIREBASE_CDN_BASE}/firebase-app.js`),
        import(`${FIREBASE_CDN_BASE}/firebase-auth.js`),
        import(`${FIREBASE_CDN_BASE}/firebase-firestore.js`),
        import(`${FIREBASE_CDN_BASE}/firebase-storage.js`),
      ]);

      const config = getFirebaseConfig();
      const existingApps = appMod.getApps();
      const app = existingApps.length ? appMod.getApp() : appMod.initializeApp(config);

      const auth = authMod.getAuth(app);
      const db = firestoreMod.getFirestore(app);
      const storage = storageMod.getStorage(app);

      let analytics = null;
      if (typeof window !== "undefined" && config.measurementId) {
        try {
          const analyticsMod = await import(`${FIREBASE_CDN_BASE}/firebase-analytics.js`);
          if (await analyticsMod.isSupported()) {
            analytics = analyticsMod.getAnalytics(app);
          }
        } catch {
          // Analytics is optional and may be blocked in private/headless contexts
        }
      }

      // Optional local Firebase Emulator support when explicitly enabled
      const emulatorCfg =
        typeof globalThis !== "undefined" ? globalThis.__CAFEORBIT_FIREBASE_EMULATORS__ : null;
      if (emulatorCfg?.enabled) {
        if (emulatorCfg.authUrl) {
          authMod.connectAuthEmulator(auth, emulatorCfg.authUrl, { disableWarnings: true });
        }
        if (emulatorCfg.firestoreHost && emulatorCfg.firestorePort) {
          firestoreMod.connectFirestoreEmulator(
            db,
            emulatorCfg.firestoreHost,
            Number(emulatorCfg.firestorePort)
          );
        }
        if (emulatorCfg.storageHost && emulatorCfg.storagePort) {
          storageMod.connectStorageEmulator(
            storage,
            emulatorCfg.storageHost,
            Number(emulatorCfg.storagePort)
          );
        }
      }

      return {
        app,
        auth,
        db,
        storage,
        analytics,
        sdk: {
          auth: authMod,
          firestore: firestoreMod,
          storage: storageMod,
        },
      };
    })().catch((err) => {
      cachedServicesPromise = null;
      throw err;
    });
  }

  return cachedServicesPromise;
}

// Pre-initialize when loaded via <script type="module" src="js/services/firebase.js">
if (typeof window !== "undefined" && isFirebaseConfigured()) {
  getFirebaseServices().catch(() => {});
}

export { isFirebaseConfigured };
