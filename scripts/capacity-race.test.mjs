/**
 * The last place in a class cannot be taken twice.
 *
 * 02-BACKEND-BLUEPRINT §4: "If your product holds a finite physical or scheduled
 * resource, the check and the write are ONE transaction. Two people hitting the
 * last slot simultaneously must not both succeed." And: "Verify by actually
 * racing it. Fill capacity to the last unit, then attempt one more, and confirm
 * it is refused with a useful message."
 *
 * So this races it, rather than reading book_member_into_session and concluding
 * that its `select ... for update` looks correct. A lock that is present in the
 * source and ineffective in practice reads identically to one that works.
 *
 * Two concurrent bookings are fired at a session with ONE place left, on two
 * separate pooled connections. Exactly one may end up 'booked'.
 */
import { withUser } from "../src/lib/db.ts";
import { signUp } from "../src/lib/auth.ts";

const stamp = Date.now();
let pass = 0, fail = 0;
const check = (n, ok, d = "") => {
  if (ok) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n}${d ? " — " + d : ""}`); }
};

/* ── set the scene: a gym, a class, a session with capacity 1, two members ── */

const up = await signUp(`race-${stamp}@luduzo.test`, "a perfectly good password", "Race", `k-race-${stamp}`);
const OWNER = up.userId;
check("owner created", up.ok === true, up.error);

const org = await withUser(OWNER, async (db) =>
  db.one("select create_organization($1,$2) as id", ["Race Gym", `race-${stamp}`]),
);
const ORG = org?.id;
check("gym created", !!ORG);

const { klass, session, m1, m2 } = await withUser(OWNER, async (db) => {
  const k = await db.one(
    "insert into classes (organization_id,name,capacity) values ($1,'Spin',1) returning id",
    [ORG],
  );
  const s = await db.one(
    `insert into class_sessions (organization_id,class_id,starts_at,capacity,status)
     values ($1,$2, now() + interval '1 day', 1, 'scheduled') returning id`,
    [ORG, k.id],
  );
  const a = await db.one(
    "insert into members (organization_id,first_name,last_name,status) values ($1,'Ada','One','active') returning id",
    [ORG],
  );
  const b = await db.one(
    "insert into members (organization_id,first_name,last_name,status) values ($1,'Grace','Two','active') returning id",
    [ORG],
  );
  return { klass: k, session: s, m1: a, m2: b };
});
check("a class session with exactly ONE place exists", !!session?.id);

/* ── the race ───────────────────────────────────────────────────────────── */

// Fired together, on two separate pooled connections. If the lock is real, one
// blocks until the other commits and then sees the seat taken.
const [r1, r2] = await Promise.all([
  withUser(OWNER, async (db) =>
    db.one("select book_member_into_session($1,$2) as result", [session.id, m1.id])),
  withUser(OWNER, async (db) =>
    db.one("select book_member_into_session($1,$2) as result", [session.id, m2.id])),
]);

const results = [r1?.result, r2?.result].sort();
console.log(`  → outcomes: ${JSON.stringify(results)}`);

check("both calls returned an outcome (neither errored out)", r1?.result && r2?.result);
check("exactly ONE was booked", results.filter((r) => r === "booked").length === 1,
      JSON.stringify(results));
check("the other was WAITLISTED, not silently dropped",
      results.filter((r) => r === "waitlisted").length === 1, JSON.stringify(results));

/* ── and the database agrees with what the callers were told ───────────── */

const rows = await withUser(OWNER, async (db) =>
  db.query("select status, count(*)::int as n from bookings where session_id=$1 group by status order by status",
           [session.id]),
);
console.log(`  → rows: ${JSON.stringify(rows)}`);

const booked = rows.find((r) => r.status === "booked")?.n ?? 0;
check("the DATABASE holds exactly one 'booked' row", booked === 1, `found ${booked}`);
check("no seat was double-taken", booked <= 1, `found ${booked}`);

/* ── a third booking is refused too, not just the racing one ────────────── */

const third = await withUser(OWNER, async (db) => {
  const m = await db.one(
    "insert into members (organization_id,first_name,last_name,status) values ($1,'Third','Three','active') returning id",
    [ORG],
  );
  return db.one("select book_member_into_session($1,$2) as result", [session.id, m.id]);
});
check("a later booking is waitlisted, not booked", third?.result === "waitlisted", third?.result);

console.log(`\n${pass} passed, ${fail} failed`);
console.log(`cleanup-org=${ORG}`);
process.exit(fail ? 1 : 0);
