/**
 * CafeOrbit Custom Claims Operator Utility (Local / Admin SDK only — Spark-plan safe).
 *
 * Requires:
 * - `firebase-admin` installed in your operator environment (never bundled to browsers)
 * - `GOOGLE_APPLICATION_CREDENTIALS=/path/to/serviceAccountKey.json` (never commit keys)
 *
 * Usage:
 *   node scripts/manage-custom-claims.mjs --verify --email=chef@example.com
 *   node scripts/manage-custom-claims.mjs --set --email=chef@example.com --role=chef
 *   node scripts/manage-custom-claims.mjs --clear --email=former.staff@example.com
 */

const VALID_PRIVILEGED_ROLES = new Set(["super_master", "chef", "cashier"]);

function parseArgs(argv) {
  const args = {};
  for (const raw of argv) {
    if (!raw.startsWith("--")) continue;
    const eqIdx = raw.indexOf("=");
    if (eqIdx === -1) {
      args[raw.slice(2)] = true;
    } else {
      args[raw.slice(2, eqIdx)] = raw.slice(eqIdx + 1);
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const email = String(args.email || "").trim().toLowerCase();
  const mode = args.verify ? "verify" : args.set ? "set" : args.clear ? "clear" : "";

  if (!mode || !email) {
    console.error(
      "Usage:\n" +
        "  node scripts/manage-custom-claims.mjs --verify --email=<user-email>\n" +
        "  node scripts/manage-custom-claims.mjs --set --email=<user-email> --role=<super_master|chef|cashier>\n" +
        "  node scripts/manage-custom-claims.mjs --clear --email=<user-email>"
    );
    process.exit(1);
  }

  if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    console.error("Missing GOOGLE_APPLICATION_CREDENTIALS environment variable pointing to your Firebase service account JSON.");
    process.exit(1);
  }

  let admin;
  try {
    ({ default: admin } = await import("firebase-admin"));
  } catch {
    console.error("Package `firebase-admin` is not installed in this environment. Install it in an isolated operator folder before running this script.");
    process.exit(1);
  }

  if (admin.apps.length === 0) {
    admin.initializeApp({ credential: admin.credential.applicationDefault() });
  }

  const auth = admin.auth();
  const userRecord = await auth.getUserByEmail(email);

  if (mode === "verify") {
    console.log(
      JSON.stringify(
        {
          uid: userRecord.uid,
          email: userRecord.email,
          disabled: userRecord.disabled,
          emailVerified: userRecord.emailVerified,
          customRoleClaim: userRecord.customClaims?.role ?? null,
        },
        null,
        2
      )
    );
    return;
  }

  if (mode === "clear") {
    const nextClaims = { ...(userRecord.customClaims || {}) };
    delete nextClaims.role;
    await auth.setCustomUserClaims(userRecord.uid, nextClaims);
    await auth.revokeRefreshTokens(userRecord.uid);
    console.log(JSON.stringify({ uid: userRecord.uid, email: userRecord.email, customRoleClaim: null, tokensRevoked: true }, null, 2));
    return;
  }

  const role = String(args.role || "").trim();
  if (!VALID_PRIVILEGED_ROLES.has(role)) {
    console.error(`Invalid --role="${role}". Allowed values: super_master, chef, cashier.`);
    process.exit(1);
  }

  const nextClaims = { ...(userRecord.customClaims || {}), role };
  await auth.setCustomUserClaims(userRecord.uid, nextClaims);
  await auth.revokeRefreshTokens(userRecord.uid);
  console.log(JSON.stringify({ uid: userRecord.uid, email: userRecord.email, customRoleClaim: role, tokensRevoked: true }, null, 2));
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
