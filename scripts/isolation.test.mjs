/**
 * Tenant isolation across EVERY org-scoped table — not a sample of them.
 *
 * The existing probes cover 23 tables chosen by hand. Hand-chosen coverage has
 * a specific failure mode: the table nobody thought about is exactly the one
 * with the missing policy, and a passing suite says nothing about it. So this
 * suite chooses nothing. It reads the catalog, finds every table carrying an
 * organization_id, and drives all of them.
 *
 * WHY AN INSERT IS THE SHARP TEST.
 * A read test is weak: `select ... where organization_id = <other gym>` returns
 * zero rows whether the policy is airtight or the table is simply empty. That
 * is a vacuous pass, and a suite full of them reads as confidence.
 *
 * An INSERT cannot be vacuous. Either the database refuses to let gym B write a
 * row stamped with gym A's id, or it does not.
 *
 * Verified on the box before relying on it: RLS WITH CHECK is evaluated BEFORE
 * not-null and foreign-key constraints. An insert naming only organization_id
 * came back "new row violates row-level security policy" rather than a not-null
 * error, so a minimal one-column insert is a clean probe on every table and no
 * result here is ambiguous.
 *
 * THE THIRD CHECK, which is the one that catches over-correction: gym B writing
 * into gym B. A policy that denies everybody is perfectly isolated and useless.
 * Whether an owner SHOULD be able to write a given table is not hard-coded here
 * either — it is derived from whether an INSERT policy exists for them.
 */
import pg from "pg";
import { withUser } from "../src/lib/db.ts";
import { signUp } from "../src/lib/auth.ts";

const stamp = Date.now();
let pass = 0, fail = 0;
const check = (n, ok, d = "") => {
  if (ok) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n}${d ? " — " + d : ""}`); }
};

const owner = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
const catalog = async (sql, params) => (await owner.query(sql, params)).rows;

/* ── two gyms ───────────────────────────────────────────────────────────── */

async function makeGym(tag, name) {
  const up = await signUp(`iso-${tag}-${stamp}@luduzo.test`, "a perfectly good password", tag, `k-i${tag}-${stamp}`);
  const org = (await withUser(up.userId, async (d) =>
    d.one("select create_organization($1,$2) as id", [name, `iso-${tag}-${stamp}`]))).id;
  return { userId: up.userId, org };
}
const A = await makeGym("a", "Isolation A");
const B = await makeGym("b", "Isolation B");
check("two gyms exist", !!A.org && !!B.org);

/* ── every org-scoped table, and whether its owner may write it ─────────── */

const tables = await catalog(`
  select c.relname as table,
         (select string_agg(pg_get_expr(p.polwithcheck, p.polrelid), ' AND ')
            from pg_policy p
           where p.polrelid = c.oid
             and p.polcmd in ('a', '*')                        -- INSERT or ALL
             and ('authenticated'::regrole = any(p.polroles) or p.polroles = '{0}')
         ) as insert_check,
         (select array_agg(col.column_name::text)
            from information_schema.columns col
           where col.table_schema = 'public' and col.table_name = c.relname
         ) as columns
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
     and exists (select 1 from information_schema.columns col
                  where col.table_schema = 'public' and col.table_name = c.relname
                    and col.column_name = 'organization_id')
   order by c.relname`);

/**
 * Can a bare `insert (organization_id)` be EXPECTED to satisfy this table's
 * write policy?
 *
 * Only when the policy asks about nothing else. internal_messages demands
 * `from_user = auth.uid()` and member_workout_logs demands the row belong to a
 * member linked to the caller — both entirely correct, and both impossible for
 * a one-column insert to satisfy. An earlier version of this suite reported
 * those two as defects, which would have led to "fixing" two policies that were
 * right. The expectation is now derived from the policy's own text rather than
 * from the mere existence of a policy.
 */
function bareInsertShouldPass(t) {
  if (!t.insert_check) return false;                 // no INSERT policy at all
  const others = (t.columns ?? []).filter((c) => c !== "organization_id");
  // Tokenise the policy expression into identifiers and test membership. A
  // word-boundary regex would be the obvious move and was the first attempt;
  // inside a JS string the boundary escape kept collapsing to the BACKSPACE
  // character, which matches nothing, so every table silently looked
  // unconditional. Tokenising needs no escapes and is stricter anyway.
  const words = new Set(t.insert_check.match(/[a-z_][a-z0-9_]*/gi) ?? []);
  return !others.some((c) => words.has(c));
}

check(`the catalog names ${tables.length} org-scoped tables to drive`, tables.length >= 60, String(tables.length));

/**
 * Attempt one insert as `user`, stamped with `org`. Returns the error class:
 *   "rls"  — the database refused on policy grounds
 *   "other:<code>" — it got past RLS and failed on something else (not-null,
 *                    foreign key). That means the POLICY allowed it.
 *   null   — it succeeded outright.
 */
async function tryInsert(userId, table, org) {
  try {
    await withUser(userId, async (d) =>
      d.query(`insert into ${table} (organization_id) values ($1)`, [org]));
    return null;
  } catch (err) {
    const msg = String(err?.message ?? "");
    if (/row-level security/i.test(msg) || err?.code === "42501") return "rls";
    return `other:${err?.code ?? "?"}`;
  }
}

/* ── the sweep ──────────────────────────────────────────────────────────── */

const leaks = [];
const denied = [];
const readable = [];
const conditional = [];

for (const t of tables) {
  const { table } = t;
  // 1. gym B may not write a row belonging to gym A. No exceptions, ever.
  const foreign = await tryInsert(B.userId, table, A.org);
  if (foreign !== "rls") leaks.push(`${table} (${foreign ?? "INSERT SUCCEEDED"})`);

  // 2. gym B may not READ gym A's rows.
  const seen = await withUser(B.userId, async (d) =>
    d.one(`select count(*)::int n from ${table} where organization_id = $1`, [A.org])).catch(() => ({ n: -1 }));
  if ((seen?.n ?? 0) !== 0) readable.push(`${table} (${seen?.n} rows)`);

  // 3. the other direction: a policy that denies everyone is not isolation,
  //    it is a broken table. Only asserted where an INSERT policy exists.
  if (bareInsertShouldPass(t)) {
    const own = await tryInsert(B.userId, table, B.org);
    if (own === "rls") denied.push(table);
  } else if (t.insert_check) {
    // Reported, not asserted: the policy legitimately wants more than a gym id.
    conditional.push(table);
  }
}

check(`no gym can write a row into another gym's ${tables.length} tables`,
      leaks.length === 0, leaks.join("; "));
check(`no gym can read another gym's rows in any of the ${tables.length} tables`,
      readable.length === 0, readable.join("; "));
check("no table refuses its own owner where its policy asks only for a gym id",
      denied.length === 0, denied.join("; "));
console.log(`  · ${conditional.length} table(s) require more than a gym id to write — not asserted, by design: ${conditional.join(", ")}`);

/* ── update and delete, on a table that actually has a row ──────────────── */

await withUser(A.userId, async (d) =>
  d.query("insert into members (organization_id,first_name,last_name,status) values ($1,'Iso','Target','active')", [A.org]));
const target = await withUser(A.userId, async (d) =>
  d.one("select id from members where organization_id=$1", [A.org]));

const upd = await withUser(B.userId, async (d) =>
  d.query("update members set first_name='Hijacked' where id=$1 returning id", [target.id]));
check("a rival gym's UPDATE touches nothing", upd.length === 0, `${upd.length} rows`);

const del = await withUser(B.userId, async (d) =>
  d.query("delete from members where id=$1 returning id", [target.id]));
check("a rival gym's DELETE touches nothing", del.length === 0, `${del.length} rows`);

const intact = await withUser(A.userId, async (d) =>
  d.one("select first_name from members where id=$1", [target.id]));
check("...and the row is exactly as its owner left it", intact?.first_name === "Iso", intact?.first_name);

/* ── the anonymous caller ───────────────────────────────────────────────── */

const anonTables = [];
for (const { table } of tables.slice(0, 20)) {
  try {
    const rows = await (await import("../src/lib/db.ts")).withAnon(async (d) =>
      d.query(`select count(*)::int n from ${table}`));
    if ((rows?.[0]?.n ?? 0) > 0) anonTables.push(`${table} (${rows[0].n})`);
  } catch { /* refused outright, which is the correct answer */ }
}
check("an anonymous caller reads nothing from the first 20 tables", anonTables.length === 0, anonTables.join("; "));

/* ── cleanup ────────────────────────────────────────────────────────────── */

for (const org of [A.org, B.org]) await catalog("select erase_organization($1,$2)", [org, "isolation suite fixture"]);
for (const u of [A.userId, B.userId]) await catalog("select erase_user($1,$2)", [u, "isolation suite fixture"]);
const left = await catalog("select count(*)::int n from organizations where slug like $1", [`iso-%-${stamp}`]);
check("cleans up after itself, verified", left[0].n === 0, `${left[0].n} left`);

await owner.end();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
