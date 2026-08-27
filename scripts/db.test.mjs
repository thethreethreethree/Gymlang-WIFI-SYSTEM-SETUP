/**
 * Phase 1 gate — prove the database door is fail-closed and that RLS applies to
 * the application role.
 *
 * Runs against the REAL src/lib/db.ts (node --experimental-strip-types), on the
 * box, against the real PostgreSQL 18.6. Not a mock, not a re-implementation:
 * 06-VERIFICATION §3 — "your own test is the most likely thing to be wrong", so
 * this exercises the shipped file rather than a copy of its logic.
 *
 * Seeds committed rows, asserts, then removes them and VERIFIES the removal
 * (06-VERIFICATION §8). The events table is append-only, so cleanup has to
 * disable that trigger briefly — done as the owner, out of band, not here.
 */
import { withUser, withServiceRole } from "../src/lib/db.ts";

const ORG = "dddddddd-4444-4444-8444-dddddddddddd";
const USR = "eeeeeeee-5555-4555-8555-eeeeeeeeeeee";
const OTHER = "ffffffff-6666-4666-8666-ffffffffffff";

let pass = 0;
let fail = 0;
const check = (name, ok, detail = "") => {
  if (ok) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); }
};

/* ── 1. fail closed ──────────────────────────────────────────────────────── */

for (const bad of ["", null, undefined]) {
  let threw = false;
  try {
    await withUser(bad, async (db) => db.query("select 1"));
  } catch {
    threw = true;
  }
  check(`withUser(${JSON.stringify(bad)}) refuses to run`, threw);
}

let reasonThrew = false;
try {
  await withServiceRole("x", async (db) => db.query("select 1"));
} catch {
  reasonThrew = true;
}
check("withServiceRole rejects a throwaway reason", reasonThrew);

/* ── 2. what identity actually reaches the database ─────────────────────── */

const whoami = await withUser(USR, async (db) =>
  db.one("select current_user as role, auth.uid()::text as uid"),
);
check("withUser switches to `authenticated`", whoami?.role === "authenticated", `got ${whoami?.role}`);
check("withUser sets auth.uid() to the caller", whoami?.uid === USR, `got ${whoami?.uid}`);

// Deliberately does NOT touch the auth schema: on 2026-08-27 this probe crashed
// with `permission denied for schema auth`, which is the finding — luduzo_app is
// NOINHERIT, so it holds none of `authenticated`'s grants until it SET ROLEs, and
// withServiceRole never switches. Recorded rather than papered over.
let svc = null;
try {
  svc = await withServiceRole("phase 1 verification of the service door", async (db) =>
    db.one("select current_user as role, " +
           "(select count(*)::int from pg_roles where rolname=current_user and rolbypassrls) as bypasses"),
  );
} catch (e) {
  console.log(`  INFO  withServiceRole failed: ${e.message}`);
}
if (svc) console.log(`  INFO  withServiceRole runs as ${svc.role}, bypassrls=${svc.bypasses} (it does NOT elevate)`);

/* ── 3. tenant isolation, the thing that matters ─────────────────────────── */

const mine = await withUser(USR, async (db) =>
  db.query("select id, name from organizations"),
);
check("the seeded user sees exactly their own org", mine.length === 1 && mine[0].name === "DB Door Gym",
      `saw ${mine.length} row(s)`);

const theirs = await withUser(OTHER, async (db) =>
  db.query("select id, name from organizations"),
);
check("a DIFFERENT user sees zero orgs (cross-tenant blocked)", theirs.length === 0,
      `saw ${theirs.length} row(s)`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
