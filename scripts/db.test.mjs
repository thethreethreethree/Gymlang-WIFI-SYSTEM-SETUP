/**
 * Phase 1 gate — the database door is fail-closed, and RLS applies to the app role.
 *
 * Runs against the REAL src/lib/db.ts on the box, against the real PostgreSQL.
 * Not a mock and not a re-implementation: 06-VERIFICATION section 3 — "your own
 * test is the most likely thing to be wrong" — so this exercises the shipped file.
 *
 * SELF-CONTAINED, and that was a correction. The first version relied on fixtures
 * seeded by hand outside the test. They were later cleaned up, and the test then
 * failed with "saw 0 rows" against perfectly good code. It went unnoticed because
 * each suite had only ever been run alone; it surfaced the first time
 * `npm run test:box` ran the chain end to end. A test that depends on state it
 * does not create is a test that will lie eventually.
 */
import { withUser, withAnon } from "../src/lib/db.ts";
import { signUp } from "../src/lib/auth.ts";

const stamp = Date.now();
const OTHER = "ffffffff-6666-4666-8666-ffffffffffff";

let pass = 0;
let fail = 0;
const check = (name, ok, detail = "") => {
  if (ok) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? " - " + detail : ""}`); }
};

/* -- 1. fail closed ------------------------------------------------------- */

for (const bad of ["", null, undefined]) {
  let threw = false;
  try {
    await withUser(bad, async (db) => db.query("select 1"));
  } catch {
    threw = true;
  }
  check(`withUser(${JSON.stringify(bad)}) refuses to run`, threw);
}

/* -- 2. which role actually reaches the database -------------------------- */

const anonRole = await withAnon(async (db) => db.one("select current_user as role"));
check("withAnon switches to the unprivileged anon role", anonRole?.role === "anon", `got ${anonRole?.role}`);

// withServiceRole was tested here until 2026-08-27, when it was deleted (founder
// decision) after being measured on the box: it ran as luduzo_app with
// bypassrls=0 and no identity, so it elevated nothing and could not even read
// the auth schema. Privileged work goes through SECURITY DEFINER functions now.

/* -- 3. seed our own fixtures --------------------------------------------- */

const up = await signUp(`dbdoor-${stamp}@luduzo.test`, "a perfectly good password", "DB Door", `k-db-${stamp}`);
check("a user can be created to test with", up.ok === true, up.error);
const USR = up.userId;

const whoami = await withUser(USR, async (db) =>
  db.one("select current_user as role, auth.uid()::text as uid"),
);
check("withUser switches to `authenticated`", whoami?.role === "authenticated", `got ${whoami?.role}`);
check("withUser sets auth.uid() to the caller", whoami?.uid === USR, `got ${whoami?.uid}`);

const org = await withUser(USR, async (db) =>
  db.one("select create_organization($1,$2) as id", ["DB Door Gym", `dbdoor-${stamp}`]),
);
const ORG = org?.id;
check("that user can create a gym", !!ORG);

/* -- 4. tenant isolation, the thing that matters -------------------------- */

const mine = await withUser(USR, async (db) =>
  db.query("select id, name from organizations"),
);
check("the seeded user sees exactly their own org",
      mine.length === 1 && mine[0].name === "DB Door Gym", `saw ${mine.length} row(s)`);

const theirs = await withUser(OTHER, async (db) =>
  db.query("select id, name from organizations"),
);
check("a DIFFERENT user sees zero orgs (cross-tenant blocked)", theirs.length === 0,
      `saw ${theirs.length} row(s)`);

console.log(`\n${pass} passed, ${fail} failed`);
console.log(`cleanup-org=${ORG}`);
process.exit(fail ? 1 : 0);
