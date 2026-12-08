# CafeOrbit – Backup, Recovery & Data Protection Guide

**Project**: CafeOrbit – Smart Cafe Management System  
**Firebase Project ID**: `cafeorbit-2ea2d`  
**GitHub Origin**: `https://github.com/Gorava-Tharun/CafeOrbit.git` (`main`)

---

## 1. Source Code Backup Procedure

All frontend HTML, CSS, JavaScript ES6+ modules, visual assets, `firebase.json`, `firestore.rules`, and `storage.rules` are version-controlled in Git and backed up to GitHub (`origin/main`).

### Routine Backup Steps
1. Inspect local status before staging:
   ```bash
   git status
   ```
2. Confirm no secrets, `.env*`, service account JSONs, or local CSV exports appear in untracked/staged files (`.gitignore` excludes `.env*`, `*firebase-adminsdk*.json`, `*serviceAccount*.json`, `*service-account*.json`, `*.pem`, `*.key`, `*.p12`, `.firebase/`, `node_modules/`, `dist/`, `build/`, `*.log`, `test-data/`, and `local-data/`).
3. Note: `js/services/firebase-config.js` stores **public** Firebase Web App client identifiers required by the browser and is safe to track. Never place Firebase Admin SDK keys or passwords inside the repository.
4. Stage, review staged files, commit, and push cleanly (never force push to `main`):
   ```bash
   git add .
   git status
   git commit -m "Describe changes clearly"
   git push origin main
   ```

---

## 2. Firebase Data Inventory & Backup Options

### A. Critical Cloud Firestore Collections (`cafeorbit-2ea2d`)

| Collection | Business Records Stored | Sensitivity / Protection |
| :--- | :--- | :--- |
| `users` | Customer profiles (`uid`, `fullName`, `email`, `phone`, `role: "user"`, `isActive`) | PII; readable by self or `super_master` only |
| `employees` | Chef & Cashier rosters (`employeeId`, `role`, `joiningDate`, `isActive`, `photoURL`) | Staff metadata; readable by self or `super_master`; writable by `super_master` |
| `categories` | Menu category metadata, `displayOrder`, `isActive`, image URL | Public read; `super_master` write |
| `menu` | Dishes/drinks, prices, discount prices, dietary flags, availability, `isArchived` | Public read; `super_master` write |
| `orders` | Customer orders, line items, totals, status timeline, timestamps | Read by staff or owning customer; strict role-scoped status updates |
| `bills` | Snapshot invoices (`billNumber`, tax breakdown, cafe details at bill time, `paymentStatus`) | Read by Cashier, `super_master`, or owning customer; financial audit record |
| `payments` | Settled/pending/refunded transactions, `refundHistory`, `transactionRef` | Read by Cashier, `super_master`, or owning customer; non-negative invariants |
| `inventory` | Ingredient stock levels, `minStockQuantity`, units, costs, `isArchived` | Strictly `super_master` read/write |
| `inventoryTransactions` | Immutable stock-in / stock-out / adjustment audit trail | Strictly `super_master` read/write |
| `suppliers` | Vendor directory, contacts, supplied categories, GSTIN | Strictly `super_master` read/write |
| `notifications` | Announcements, event alerts (`EVT-*`), `readBy` receipts | Read by recipient UID, permitted role, or `super_master` |
| `cafeSettings` | `default` (full profile/hours/tax/ordering/branding) & `public` (storefront display subset) | `public`: public read; `default`: staff read; `super_master` write |

### B. Firebase Firestore Backup Options & Billing Requirements

| Option | Availability on Spark (Free) | Blaze (Paid) Required? | Notes |
| :--- | :--- | :--- | :--- |
| **Managed Firestore Export / Import (`gcloud firestore export gs://...`)** | No | **Yes (Google Cloud Billing / Blaze)** | Official full-database snapshot to Cloud Storage bucket; requires Blaze billing enabled on `cafeorbit-2ea2d`. |
| **Scheduled Automated Daily Exports (Cloud Scheduler + Cloud Functions)** | No | **Yes (Blaze)** | Requires Cloud Functions, Cloud Scheduler, and Cloud Storage bucket billing. |
| **Firestore Point-in-Time Recovery (PITR)** | No | **Yes (Blaze)** | Minute-granularity 7-day history recovery; paid GCP add-on. |
| **Manual Reports CSV Export (Super Master UI)** | **Yes (Free)** | No | Built into `#reports`: exports filtered order/sales summary CSV locally (`Sales & Analytics`). |
| **Local Read-Only Admin Export (Manual CLI / Local Script)** | **Yes (within Spark free daily read quota)** | No | Operator-run read-only script outside the browser repo using an offline secured service account JSON (never stored in Git or frontend). Best free alternative until Blaze is approved. |

### C. Firebase Storage Assets (`cafeorbit-2ea2d.firebasestorage.app`)
- **Paths defined in `storage.rules`**: `/menu/**`, `/categories/**`, `/branding/**` (public read, `super_master` write <= 5 MB JPG/PNG/WebP), `/profiles/customers/{uid}/**`, `/profiles/employees/{uid}/**` (private read, <= 2 MB JPG/PNG/WebP).
- **Backup Options**: Mirror uploaded image folders locally before destructive replacements, or keep canonical brand/menu source images inside an offline encrypted archive. Cloud Storage Transfer Service / Nearline archival requires Blaze billing beyond Spark limits.

---

## 3. Recovery Procedures

| Incident Scenario | Reversible? | Recovery Procedure |
| :--- | :--- | :--- |
| **Website Source Code Loss / Bad Edit** | **Yes** | Clone or pull `https://github.com/Gorava-Tharun/CafeOrbit.git` (`git clone` or `git checkout <commit-hash> -- <path>`), inspect `git log`, and redeploy clean build after review. |
| **Incorrect Menu or Category Updates** | **Yes** | Use Super Master `#menu-management` / `#categories` to restore fields, prices, `isAvailable`, or unarchive items. Keep offline copy of menu catalog JSON for reference. Note: historical `orders` & `bills` snapshot item prices/names cleanly and are unaffected by menu edits. |
| **Incorrect Inventory Quantity Update** | **Yes (via compensating adjustment)** | Inspect `#inventory` transaction history (`inventoryTransactions` preserves `previousQuantity` and `newQuantity`), then record a correcting `adjustment` / `stock_in` entry rather than deleting history. |
| **Accidental Order Status or Customer Record Change** | **Partially** | Non-terminal mistakes can be corrected by authorized staff/owner; `completed`/`cancelled` orders have immutable audit timelines by design (`ALLOWED_ORDER_TRANSITIONS`). Customer deactivation (`isActive: false`) is reversible in `#customers`. |
| **Accidental Document Deletion in Firestore** | **Only if backed up externally** | Cloud Firestore without Blaze PITR / prior export **cannot recover hard-deleted documents** once deleted. For critical business records (`menu`, `inventory`, `users`, `employees`, `suppliers`), CafeOrbit uses **soft-archive / deactivation (`isArchived` / `isActive`)** to avoid irreversible data loss. |
| **Firebase Configuration Problem (`firebase-config.js` / Authorized Domains)** | **Yes** | Restore `js/services/firebase-config.js` from Git (`693042f`), re-verify Web App values in Firebase Console → Project Settings, and confirm production domain under Firebase Authentication → Settings → Authorized Domains. |
| **Authentication / Custom Claim Access Problem** | **Requires Admin SDK / Console** | Customers can use Forgot Password on `login.html`. If a `super_master`, `chef`, or `cashier` loses custom claims or needs revocation, sign in to Firebase Console / run a secured Admin SDK utility (`setCustomUserClaims` / `revokeRefreshTokens`) and have the user sign out and back in (`getIdTokenResult(true)`). |

---

## 4. Data Protection Guardrails

- **No Passwords or Card Data in Firestore**: Passwords live strictly inside Firebase Authentication. CafeOrbit stores no raw passwords, CVVs, or card numbers in Firestore, `localStorage`, or `sessionStorage`.
- **Role-Based Security Enforcement**:
  - `firestore.rules` verifies custom claims safely via `request.auth.token.get('role', '')`.
  - Customers (`user`) cannot self-assign privileged roles, cannot read other customers' orders/bills/payments/profiles, and cannot write to `menu`, `categories`, `inventory`, `suppliers`, `employees`, `cafeSettings`, or `notifications`.
  - Chef writes are constrained strictly to kitchen status transitions (`preparing` / `ready`) on `orders`.
  - Cashier operations cover `bills`, `payments`, and counter `orders` handoff with non-negative numeric invariants and immutable order totals/ownership.
  - Sensitive owner modules (`inventory`, `inventoryTransactions`, `suppliers`, `employees`, `cafeSettings/default`) require `super_master`.
- **Storage Enforcement**: `storage.rules` restricts writes to valid JPG/PNG/WebP images within size limits (2 MB profiles, 5 MB catalog/branding) and prevents public reads of `/profiles/customers/` and `/profiles/employees/`.

---

## 5. Backup Limitations & Manual Checklist

### Limitations Under Current Spark / Unbilled Setup
- Automated Google Cloud Firestore exports, scheduled Cloud Storage backups, and Point-in-Time Recovery (PITR) are **unavailable without enabling Firebase Blaze billing**.
- `CAFEORBIT` includes Step 22 security hardening (`firestore.rules`, `storage.rules`) locally, which **must be manually reviewed and published** in Firebase Console before production data relies on them.

### Operator Backup & Safety Checklist (Before Releases or Rule Changes)
- [ ] Run `git status` and confirm zero secrets/credentials are staged.
- [ ] Verify latest clean commit is pushed to `https://github.com/Gorava-Tharun/CafeOrbit.git` (`main`).
- [ ] Keep offline backup copies of `firestore.rules` and `storage.rules` tagged per release commit.
- [ ] Export current Reports CSV (`#reports`) from Super Master dashboard to an encrypted local folder before major updates.
- [ ] Verify offline record of `cafeSettings/default` profile, tax rates, and business hours before modifying settings.
- [ ] Confirm any external Firebase Admin CLI export files (`*.json` / `*.csv`) are stored **outside** the repository folder (`test-data/` / `local-data/` are gitignored).
