/**
 * CafeOrbit Firebase Web App Configuration (cafeorbit-2ea2d).
 *
 * Security notes:
 * - Contains only public Firebase Web App identifiers safe for browser code.
 * - Never place Firebase Admin SDK credentials or private keys in frontend files.
 * - Hosting/dev environments may also inject `window.__CAFEORBIT_FIREBASE_CONFIG__`.
 */

export const DEFAULT_FIREBASE_CONFIG = Object.freeze({
  apiKey: "AIzaSyDQkXPAtx3up-68WzD1OIR08q0GZdUzcMI",
  authDomain: "cafeorbit-2ea2d.firebaseapp.com",
  projectId: "cafeorbit-2ea2d",
  storageBucket: "cafeorbit-2ea2d.firebasestorage.app",
  messagingSenderId: "1098670047885",
  appId: "1:1098670047885:web:0df84ea4b910f75b9918c4",
  measurementId: "G-YK7RVSSTB8",
});

/**
 * Resolves the active Firebase Web configuration from runtime environment
 * (`window.__CAFEORBIT_FIREBASE_CONFIG__`) or `DEFAULT_FIREBASE_CONFIG`.
 * @returns {Record<string, string>}
 */
export function getFirebaseConfig() {
  const runtimeConfig =
    typeof globalThis !== "undefined" && globalThis.__CAFEORBIT_FIREBASE_CONFIG__
      ? globalThis.__CAFEORBIT_FIREBASE_CONFIG__
      : null;

  const source = runtimeConfig || DEFAULT_FIREBASE_CONFIG;
  return {
    apiKey: String(source.apiKey || "").trim(),
    authDomain: String(source.authDomain || "").trim(),
    projectId: String(source.projectId || "").trim(),
    storageBucket: String(source.storageBucket || "").trim(),
    messagingSenderId: String(source.messagingSenderId || "").trim(),
    appId: String(source.appId || "").trim(),
    measurementId: String(source.measurementId || "").trim(),
  };
}

/**
 * Checks whether valid non-placeholder Firebase configuration values exist.
 * @returns {boolean}
 */
export function isFirebaseConfigured() {
  const cfg = getFirebaseConfig();
  const required = [cfg.apiKey, cfg.authDomain, cfg.projectId, cfg.appId];
  return required.every(
    (val) => Boolean(val) && !val.startsWith("YOUR_") && !val.includes("your-project-id")
  );
}
