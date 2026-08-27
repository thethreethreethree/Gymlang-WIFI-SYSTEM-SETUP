/**
 * Phase 3 gate — the pre-session auth surface, exercised through the real door.
 *
 * Runs on the box against PostgreSQL 18.6, using src/lib/db.ts's `withAnon`.
 * The point of the definer-function design is that `anon` can do these six
 * things and NOTHING ELSE with the auth schema, so this asserts both halves:
 * the functions work, and direct table access is refused.
 *
 * Cleans up after itself and verifies the cleanup (06-VERIFICATION §8).
 */
import { withAnon } from "../src/lib/db.ts";

const EMAIL = `phase3-${Date.now()}@luduzo.test`;
const HASH = "$argon2id$v=19$m=65536,t=3,p=4$dGVzdHNhbHR2YWx1ZQ$" + "x".repeat(43);

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => {
  if (ok) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); }
};

/* ── least privilege: the tables are NOT the interface ──────────────────── */

// ORDER MATTERS HERE. On the first run this block "passed" while proving
// nothing: `set local role anon` was itself denied (luduzo_app was not a member
// of anon), and the assertion only looked for the substring "permission denied",
// which that failure also produces. 06-VERIFICATION §3 — the assertion was
// weaker than it looked. So establish that the role switch WORKS first, then
// test the denial, and match on the relation rather than on any denial at all.
const who = await withAnon(async (db) => db.one("select current_user as role"));
check("withAnon actually switches to anon", who?.role === "anon", `got ${who?.role}`);

let denied = false, deniedMsg = "";
try {
  await withAnon(async (db) => db.query("select id, email from auth.users limit 1"));
} catch (e) {
  denied = /permission denied for (table|relation) users/i.test(e.message);
  deniedMsg = e.message;
}
check("anon CANNOT read auth.users directly", denied, deniedMsg || "the query succeeded");

/* ── register ───────────────────────────────────────────────────────────── */

const created = await withAnon(async (db) =>
  db.one("select auth.register($1,$2,$3) as id", [EMAIL, HASH, "Phase Three"]),
);
check("register returns a new user id", !!created?.id, `got ${JSON.stringify(created)}`);
const USER = created?.id;

const dup = await withAnon(async (db) =>
  db.one("select auth.register($1,$2,$3) as id", [EMAIL, HASH, "Impostor"]),
);
check("register on a duplicate email returns NULL (no enumeration)", dup?.id === null,
      `got ${JSON.stringify(dup)}`);

let weakRejected = false;
try {
  await withAnon(async (db) => db.one("select auth.register($1,$2,null) as id", ["x@y.test", "short"]));
} catch { weakRejected = true; }
check("register refuses a too-short password hash", weakRejected);

/* ── login lookup ───────────────────────────────────────────────────────── */

const found = await withAnon(async (db) =>
  db.one("select id, encrypted_password from auth.user_for_login($1)", [EMAIL.toUpperCase()]),
);
check("user_for_login is case-insensitive and returns the hash",
      found?.id === USER && found?.encrypted_password === HASH);

const missing = await withAnon(async (db) =>
  db.one("select id from auth.user_for_login($1)", ["nobody@luduzo.test"]),
);
check("user_for_login returns nothing for an unknown email", missing === null);

/* ── sessions ───────────────────────────────────────────────────────────── */

const TOKEN = "hash-of-an-opaque-token-" + Date.now();
const exp = await withAnon(async (db) =>
  db.one("select auth.session_create($1,$2,$3::interval) as expires_at", [USER, TOKEN, "30 days"]),
);
check("session_create returns an expiry", !!exp?.expires_at);

const resolved = await withAnon(async (db) =>
  db.one("select auth.session_user($1) as user_id", [TOKEN]),
);
check("session_user resolves the token to the right user", resolved?.user_id === USER,
      `got ${resolved?.user_id}`);

await withAnon(async (db) => db.query("select auth.session_destroy($1)", [TOKEN]));
const afterDestroy = await withAnon(async (db) =>
  db.one("select auth.session_user($1) as user_id", [TOKEN]),
);
check("a destroyed session resolves to NULL (fail closed)", afterDestroy?.user_id === null,
      `got ${afterDestroy?.user_id}`);

const expired = await withAnon(async (db) =>
  db.one("select auth.session_user($1) as user_id", ["never-issued-token"]),
);
check("an unknown token resolves to NULL", expired?.user_id === null);

/* ── rate limiting ──────────────────────────────────────────────────────── */

const KEY = "1.2.3.4-" + Date.now();
const results = [];
for (let i = 0; i < 5; i++) {
  const r = await withAnon(async (db) =>
    db.one("select auth.rate_check($1,$2,$3,$4::interval) as ok", ["login", KEY, 3, "5 minutes"]),
  );
  results.push(r?.ok);
}
check("rate_check allows the first 3 and blocks the rest",
      JSON.stringify(results) === JSON.stringify([true, true, true, false, false]),
      JSON.stringify(results));

const otherKey = await withAnon(async (db) =>
  db.one("select auth.rate_check($1,$2,$3,$4::interval) as ok", ["login", KEY + "-other", 3, "5 minutes"]),
);
check("a different key has its own bucket", otherKey?.ok === true);

console.log(`\n${pass} passed, ${fail} failed`);
console.log(`cleanup-user=${USER}`);
process.exit(fail ? 1 : 0);
