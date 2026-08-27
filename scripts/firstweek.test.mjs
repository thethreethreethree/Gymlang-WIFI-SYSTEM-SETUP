/**
 * The owner's first week, driven end to end against the real database.
 *
 * This is as close to the kit's Phase 6 gate as can be reached without a
 * browser: the primary conversion exercised for real, with the resulting ROWS
 * read back — not a 200, not a render, the record itself (06-VERIFICATION §1,
 * both halves).
 *
 * It walks what a gym owner actually does on day one:
 *   sign up -> create the gym -> add a location WITH A CAPACITY -> add a member
 *   -> check them in -> confirm the dashboard's numbers move -> check them out
 *
 * Everything runs through withUser, so every statement is subject to the same
 * 159 RLS policies a real request is. A test that bypassed RLS would prove
 * nothing about whether the owner can actually do this.
 *
 * Creates a THROWAWAY organisation and removes it, verifying the removal. The
 * events table is append-only, so teardown disables that trigger briefly — which
 * is why teardown runs as the owner, out of band, and is verified afterwards.
 */
import { withUser, withAnon } from "../src/lib/db.ts";
import { signUp } from "../src/lib/auth.ts";

const stamp = Date.now();
const EMAIL = `firstweek-${stamp}@luduzo.test`;
const SLUG = `firstweek-${stamp}`;

let pass = 0, fail = 0;
const check = (n, ok, d = "") => {
  if (ok) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n}${d ? " — " + d : ""}`); }
};

/* ── day one: an owner signs up ─────────────────────────────────────────── */

const up = await signUp(EMAIL, "a perfectly good password", "First Week", `k-fw-${stamp}`);
check("owner account created", up.ok === true, up.error);
const OWNER = up.userId;

/* ── they create their gym ──────────────────────────────────────────────── */

const org = await withUser(OWNER, async (db) =>
  db.one("select create_organization($1,$2) as id", ["First Week Gym", SLUG]),
);
check("create_organization returns a gym", !!org?.id, JSON.stringify(org));
const ORG = org?.id;

const isOwner = await withUser(OWNER, async (db) =>
  db.one("select role::text as role from organization_members where organization_id=$1 and user_id=$2", [ORG, OWNER]),
);
check("the creator is its OWNER", isOwner?.role === "owner", `got ${isOwner?.role}`);

/* ── a location with a capacity (the thing the dashboard was inventing) ── */

const loc = await withUser(OWNER, async (db) =>
  db.one(
    "insert into locations (organization_id,name,capacity) values ($1,$2,$3) returning id, capacity",
    [ORG, "Main Floor", 45],
  ),
);
check("a location can be created with a capacity", loc?.capacity === 45, JSON.stringify(loc));

// This is the number the dashboard renders. It used to fall back to a fabricated
// 60 when no capacity was set; now it must be the real sum.
const capSum = await withUser(OWNER, async (db) =>
  db.one("select coalesce(sum(capacity),0)::int as total from locations where organization_id=$1", [ORG]),
);
check("the dashboard capacity is the REAL sum, not a fallback", capSum?.total === 45, `got ${capSum?.total}`);

/* ── a member ───────────────────────────────────────────────────────────── */

const mem = await withUser(OWNER, async (db) =>
  db.one(
    "insert into members (organization_id,first_name,last_name,email,status) values ($1,$2,$3,$4,'active') returning id",
    [ORG, "Ada", "Lovelace", `member-${stamp}@luduzo.test`],
  ),
);
check("a member can be added", !!mem?.id);
const MEMBER = mem?.id;

const activeCount = await withUser(OWNER, async (db) =>
  db.one("select count(*)::int as n from members where organization_id=$1 and status='active'", [ORG]),
);
check("the ACTIVE MEMBERS figure counts them", activeCount?.n === 1, `got ${activeCount?.n}`);

/* ── the primary conversion: a check-in ─────────────────────────────────── */

const ci = await withUser(OWNER, async (db) =>
  db.one(
    "insert into checkins (organization_id,member_id,location_id,method) values ($1,$2,$3,'front_desk') returning id, checked_in_at, checked_out_at",
    [ORG, MEMBER, loc.id],
  ),
);
check("the member can be checked in", !!ci?.id);
check("...and is recorded as still inside (no checkout yet)", ci?.checked_out_at === null);

// The dashboard's "in the arena now" counts open check-ins. Read it the same way.
const occ = await withUser(OWNER, async (db) =>
  db.one("select count(*)::int as n from checkins where organization_id=$1 and checked_out_at is null", [ORG]),
);
check("IN THE ARENA NOW moved to 1", occ?.n === 1, `got ${occ?.n}`);

const pct = capSum.total > 0 ? Math.round((occ.n / capSum.total) * 100) : null;
check("the capacity percentage computes without dividing by zero", pct === 2, `got ${pct}%`);

/* ── and out again ──────────────────────────────────────────────────────── */

await withUser(OWNER, async (db) =>
  db.query("update checkins set checked_out_at = now() where id = $1", [ci.id]),
);
const occAfter = await withUser(OWNER, async (db) =>
  db.one("select count(*)::int as n from checkins where organization_id=$1 and checked_out_at is null", [ORG]),
);
check("checking out returns the arena to 0", occAfter?.n === 0, `got ${occAfter?.n}`);

/* ── the append-only event stream recorded it ───────────────────────────── */

const evts = await withUser(OWNER, async (db) =>
  db.query("select event_type from events where organization_id=$1 order by occurred_at", [ORG]),
);
check("events were emitted for the work", evts.length > 0, `${evts.length} events`);
check("...including the gym being created",
      evts.some((e) => String(e.event_type).includes("organization")), evts.map((e) => e.event_type).join(", "));

/* ── isolation still holds while all this exists ────────────────────────── */

const stranger = "00000000-0000-4000-8000-000000000001";
const seen = await withUser(stranger, async (db) =>
  db.query("select id from organizations where id = $1", [ORG]),
);
check("a stranger cannot see this gym", seen.length === 0, `saw ${seen.length}`);

console.log(`\n${pass} passed, ${fail} failed`);
console.log(`cleanup-org=${ORG}`);
console.log(`cleanup-user=${OWNER}`);
process.exit(fail ? 1 : 0);
