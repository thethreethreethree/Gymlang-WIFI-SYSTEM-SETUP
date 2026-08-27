/**
 * Tenant erasure — AMD-007.
 *
 * The assertions that matter most here are the REFUSALS. An erasure path is only
 * as good as the things it will not do, because the objection to it (raised and
 * answered in AMD-007 §6) is that an append-only store with a delete path is not
 * append-only and the exception will widen. These tests are what makes that
 * answer checkable rather than a promise:
 *
 *   - UPDATE on events is still refused, with no exception path at all
 *   - deleting ONE event is still refused
 *   - deleting a live gym's events without the sanctioned path is refused
 *   - an erasure of gym A cannot reach gym B's events
 *   - nothing is erased without a reason and an audit row that outlives it
 *
 * This suite runs as the database OWNER, not as a user, because that is who the
 * erasure functions are granted to. It uses its own pool for the same reason.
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
const q = async (text, params) => (await owner.query(text, params)).rows;
const throws = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };

/**
 * Run inside one transaction, and ALWAYS roll back on failure before returning
 * the connection. Releasing a client that is still in an aborted transaction
 * poisons it for whoever gets it next — every later query comes back 25P02
 * "current transaction is aborted", which looks like a product failure and is
 * not one.
 */
const inTx = async (fn) => {
  const c = await owner.connect();
  try {
    await c.query("begin");
    await fn(c);
    await c.query("commit");
  } catch (e) {
    try { await c.query("rollback"); } catch { /* connection already gone */ }
    throw e;
  } finally {
    c.release();
  }
};

/* ── two gyms, both with history ────────────────────────────────────────── */

const a = await signUp(`erase-a-${stamp}@luduzo.test`, "a perfectly good password", "EraseA", `k-ea-${stamp}`);
const b = await signUp(`erase-b-${stamp}@luduzo.test`, "a perfectly good password", "EraseB", `k-eb-${stamp}`);

const orgA = (await withUser(a.userId, async (db) =>
  db.one("select create_organization($1,$2) as id", ["Erase A", `erase-a-${stamp}`]))).id;
const orgB = (await withUser(b.userId, async (db) =>
  db.one("select create_organization($1,$2) as id", ["Erase B", `erase-b-${stamp}`]))).id;

for (const [org, actor] of [[orgA, a.userId], [orgB, b.userId]]) {
  await withUser(actor, async (db) =>
    db.query(`insert into events (organization_id,actor_id,event_type,subject_type,payload)
              values ($1,$2,'erase.probe','probe','{}'::jsonb)`, [org, actor]));
}
const beforeA = (await q("select count(*)::int n from events where organization_id=$1", [orgA]))[0].n;
const beforeB = (await q("select count(*)::int n from events where organization_id=$1", [orgB]))[0].n;
check("both gyms have history to protect", beforeA > 0 && beforeB > 0, `A=${beforeA} B=${beforeB}`);

/* ── what is STILL forbidden ────────────────────────────────────────────── */

const upd = await throws(() => q("update events set event_type='tampered' where organization_id=$1", [orgA]));
check("UPDATE on events is still refused", !!upd && /UPDATE is not permitted/.test(upd), upd ?? "it succeeded");

const updInside = await throws(() => inTx(async (c) => {
  await c.query("select set_config('app.erasing_org',$1,true)", [orgA]);
  await c.query("update events set event_type='tampered' where organization_id=$1", [orgA]);
}));
check("UPDATE is refused EVEN with the erasure flag set — there is no exception path",
      !!updInside && /UPDATE is not permitted/.test(updInside), updInside ?? "it succeeded");

const one = await throws(() => q("delete from events where organization_id=$1", [orgA]));
check("deleting a live gym's events is refused", !!one && /sanctioned erasure/.test(one), one ?? "it succeeded");

const forged = await throws(() => inTx(async (c) => {
  // Pretending to erase B while deleting A's rows — the exact abuse the
  // per-row organization check exists to stop.
  await c.query("select set_config('app.erasing_org',$1,true)", [orgB]);
  await c.query("delete from events where organization_id=$1", [orgA]);
}));
check("an erasure of one gym cannot delete another gym's events",
      !!forged && /may not delete an event belonging to/.test(forged), forged ?? "it succeeded");
const stillA = (await q("select count(*)::int n from events where organization_id=$1", [orgA]))[0].n;
check("...and the attempt left the target gym's history untouched", stillA === beforeA, `${stillA} vs ${beforeA}`);

const noReason = await throws(() => q("select erase_organization($1,$2)", [orgA, "   "]));
check("erasing without a stated reason is refused", !!noReason && /reason is required/.test(noReason));

const noSuch = await throws(() => q("select erase_organization($1,$2)", ["00000000-0000-4000-8000-0000000000ff", "test"]));
check("erasing a gym that does not exist is refused", !!noSuch && /no such organization/.test(noSuch));

/* ── the sanctioned path ────────────────────────────────────────────────── */

const audit = (await q("select erase_organization($1,$2) as id", [orgA, "test fixture cleanup"]))[0].id;
check("a gym CAN be erased through the sanctioned path", !!audit);

const goneOrg = (await q("select count(*)::int n from organizations where id=$1", [orgA]))[0].n;
const goneEv = (await q("select count(*)::int n from events where organization_id=$1", [orgA]))[0].n;
check("the gym is gone", goneOrg === 0);
check("its history went with it", goneEv === 0);

const rec = (await q("select subject_kind, subject_label, reason, events_removed from erasures where id=$1", [audit]))[0];
check("an audit row SURVIVES the tenant it describes", !!rec);
check("...naming what was erased", rec?.subject_label === "Erase A", rec?.subject_label);
check("...why", rec?.reason === "test fixture cleanup", rec?.reason);
check("...and how much history went with it", rec?.events_removed === beforeA, `${rec?.events_removed} vs ${beforeA}`);

const survivedB = (await q("select count(*)::int n from events where organization_id=$1", [orgB]))[0].n;
check("the OTHER gym is entirely unaffected", survivedB === beforeB, `${survivedB} vs ${beforeB}`);

/* ── the flag does not leak ─────────────────────────────────────────────── */

const afterFlag = await throws(() => q("delete from events where organization_id=$1", [orgB]));
check("the erasure flag did not survive into the next statement",
      !!afterFlag && /sanctioned erasure/.test(afterFlag), afterFlag ?? "it succeeded");

/* ── erasing a person ───────────────────────────────────────────────────── */

const lastOwner = await throws(() => q("select erase_user($1,$2)", [b.userId, "requested"]));
check("the only owner of a gym cannot be erased out from under it",
      !!lastOwner && /only owner/.test(lastOwner), lastOwner ?? "it succeeded");

// `a` owned only Erase A, which is now gone, so they are nobody's last owner.
const userAudit = (await q("select erase_user($1,$2) as id", [a.userId, "test fixture cleanup"]))[0].id;
check("a person with no gym to strand CAN be erased", !!userAudit);
const goneUser = (await q("select count(*)::int n from auth.users where id=$1", [a.userId]))[0].n;
check("the person is gone", goneUser === 0);
const goneProfile = (await q("select count(*)::int n from profiles where id=$1", [a.userId]))[0].n;
check("their profile went with them", goneProfile === 0);
const userRec = (await q("select subject_kind, subject_label from erasures where id=$1", [userAudit]))[0];
check("their erasure is on the record too", userRec?.subject_kind === "user");

/* ── cleanup: erase gym B the same way, and verify ──────────────────────── */

await q("select erase_organization($1,$2)", [orgB, "test fixture cleanup"]);
await q("select erase_user($1,$2)", [b.userId, "test fixture cleanup"]);
const leftovers = (await q(
  "select count(*)::int n from organizations where slug in ($1,$2)",
  [`erase-a-${stamp}`, `erase-b-${stamp}`]))[0].n;
check("this suite cleans up after itself, and the cleanup is verified", leftovers === 0, `${leftovers} left`);
const users = (await q("select count(*)::int n from auth.users where email like $1", [`erase-%-${stamp}@luduzo.test`]))[0].n;
check("...including its users", users === 0, `${users} left`);

await owner.end();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
