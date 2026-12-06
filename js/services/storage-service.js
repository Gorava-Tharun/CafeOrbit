import { getFirebaseServices } from "./firebase.js";

/**
 * Organized Firebase Storage paths for CafeOrbit media assets.
 */
export const STORAGE_PATHS = Object.freeze({
  FOOD_IMAGES: "menu",
  CATEGORY_IMAGES: "categories",
  CUSTOMER_PROFILES: "profiles/customers",
  EMPLOYEE_PROFILES: "profiles/employees",
  CAFE_BRANDING: "branding",
});

export const ALLOWED_IMAGE_TYPES = Object.freeze([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export const MAX_PROFILE_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_CATALOG_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

/**
 * Validates file MIME type and size before initiating a Storage upload.
 * @param {File} file
 * @param {number} [maxBytes=MAX_CATALOG_IMAGE_BYTES]
 */
export function validateImageFile(file, maxBytes = MAX_CATALOG_IMAGE_BYTES) {
  if (!(file instanceof File)) {
    throw new Error("Please select an image file to upload.");
  }
  if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
    throw new Error("Only JPG, PNG, and WebP images are supported.");
  }
  if (file.size <= 0 || file.size > maxBytes) {
    const maxMb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;
    throw new Error(`Image size must be under ${maxMb} MB.`);
  }
}

function sanitizeFilename(name) {
  return String(name || "image")
    .toLowerCase()
    .replace(/[^a-z0-9.\-_]/g, "-")
    .replace(/-+/g, "-");
}

/**
 * Uploads a validated image file to the designated CafeOrbit Storage path
 * and returns `{ fullPath, downloadURL }`.
 */
export async function uploadCafeImage(file, folderPath, maxBytes = MAX_CATALOG_IMAGE_BYTES) {
  validateImageFile(file, maxBytes);

  const { storage, sdk } = await getFirebaseServices();
  const { ref, uploadBytes, getDownloadURL } = sdk.storage;

  const objectPath = `${folderPath}/${Date.now()}-${sanitizeFilename(file.name)}`;
  const storageRef = ref(storage, objectPath);

  const snapshot = await uploadBytes(storageRef, file, {
    contentType: file.type,
    cacheControl: "public,max-age=86400",
  });
  const downloadURL = await getDownloadURL(snapshot.ref);

  return { fullPath: snapshot.ref.fullPath, downloadURL };
}
