/**
 * The webhook runner — the half of the feature that was never built.
 *
 * The admin screen has let owners register webhooks since migration 0030 and
 * nothing has ever sent one; the action said so out loud: "event delivery
 * requires a background job runner (not implemented)". This is that runner.
 *
 * WHY A SEPARATE PROCESS AND NOT PART OF THE APP.
 * Delivery is slow, retried, and talks to servers we do not control. Inside a
 * request handler it would hold a web worker hostage while some gym's Zapier
 * endpoint times out. Inside a trigger it would hold a database lock. Out here
 * it can be slow, be killed, be restarted, and take nothing down with it.
 *
 * WHY IT CONNECTS AS THE OWNER.
 * It has no user. It processes every gym's queue, so there is no `auth.uid()`
 * to set and no honest way to run it as `authenticated` — this is the one
 * genuinely tenant-less job in the system. It never reads member data by choice:
 * it reads a payload the trigger already assembled, and the webhook row that
 * says where to send it.
 *
 * THE LEASE. Claiming sets next_attempt_at an hour out before any HTTP happens.
 * If this process is killed mid-flight, the delivery is not lost and is not
 * retried in a tight loop — it simply becomes due again in an hour.
 *
 *   node scripts/webhook-runner.mjs --once     one pass, then exit (systemd timer)
 *   node scripts/webhook-runner.mjs            keep going, sleeping between passes
 */
import pg from "pg";
import { deliver, backoffSeconds, isPermanent, MAX_ATTEMPTS } from "../src/lib/webhooks.ts";

const URL_ = process.env.DATABASE_URL;
if (!URL_) {
  console.error("DATABASE_URL is not set. It is written on the box, never copied from a laptop.");
  process.exit(1);
}

const ONCE = process.argv.includes("--once");
const BATCH = 25;
const IDLE_MS = 15_000;

const pool = new pg.Pool({ connectionString: URL_, max: 3 });

/**
 * Take up to BATCH deliveries that are due, marking them so no second runner
 * takes the same ones. SKIP LOCKED is what makes two runners safe to run at
 * once; without it they would block on each other and one would do nothing.
 */
async function claim() {
  const { rows } = await pool.query(
    `with due as (
       select id from webhook_deliveries
        where status in ('pending','failed') and next_attempt_at <= now()
        order by next_attempt_at
        limit $1
        for update skip locked
     )
     update webhook_deliveries d
        set attempts = d.attempts + 1,
            next_attempt_at = now() + interval '1 hour'
       from due
      where d.id = due.id
     returning d.id, d.webhook_id, d.payload, d.attempts, d.event_type`,
    [BATCH],
  );
  if (rows.length === 0) return [];

  const { rows: hooks } = await pool.query(
    `select id, url, secret, active from webhooks where id = any($1::uuid[])`,
    [rows.map((r) => r.webhook_id)],
  );
  const byId = new Map(hooks.map((h) => [h.id, h]));
  return rows.map((r) => ({ ...r, hook: byId.get(r.webhook_id) }));
}

async function settle(id, result, attempts) {
  if (result.ok) {
    await pool.query(
      `update webhook_deliveries
          set status='delivered', delivered_at=now(), last_error=null, next_attempt_at=now()
        where id=$1`,
      [id],
    );
    return "delivered";
  }

  // A 4xx that is not 408/429 means the receiver understood and refused. Trying
  // again is noise. So is trying past the ceiling.
  const terminal = isPermanent(result.status) || attempts >= MAX_ATTEMPTS;
  const wait = backoffSeconds(attempts);
  await pool.query(
    `update webhook_deliveries
        set status = $2::webhook_delivery_status,
            last_error = $3,
            next_attempt_at = now() + make_interval(secs => $4)
      where id = $1`,
    [id, terminal ? "dead" : "failed", (result.error ?? "delivery failed").slice(0, 500), terminal ? 0 : wait],
  );
  return terminal ? "dead" : `retry in ${wait}s`;
}

async function pass() {
  const batch = await claim();
  if (batch.length === 0) return 0;

  for (const item of batch) {
    // The webhook was switched off or deleted between enqueue and now. That is
    // not a failure to report — it is the owner's decision, honoured late.
    if (!item.hook || !item.hook.active) {
      await pool.query(
        `update webhook_deliveries set status='dead', last_error=$2, next_attempt_at=now() where id=$1`,
        [item.id, "the webhook was switched off before this could be sent."],
      );
      console.log(`  – ${item.event_type} skipped (webhook inactive)`);
      continue;
    }

    const result = await deliver(item.hook.url, item.hook.secret ?? "", item.payload);
    const outcome = await settle(item.id, result, item.attempts);
    const mark = result.ok ? "✓" : "✗";
    console.log(`  ${mark} ${item.event_type} → ${item.hook.url} — ${result.ok ? `${result.status}` : outcome + ": " + (result.error ?? "")}`);
  }
  return batch.length;
}

/**
 * Delivered rows are receipts, and receipts stop being useful. Failures and dead
 * letters are NOT pruned — those are the ones an owner comes looking for.
 */
async function prune() {
  const { rowCount } = await pool.query(
    `delete from webhook_deliveries where status='delivered' and delivered_at < now() - interval '30 days'`,
  );
  if (rowCount > 0) console.log(`  pruned ${rowCount} delivered receipt(s) older than 30 days`);
}

let stopping = false;
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { stopping = true; });

try {
  do {
    const n = await pass();
    if (ONCE) { await prune(); break; }
    if (n === 0) await new Promise((r) => setTimeout(r, IDLE_MS));
  } while (!stopping);
} finally {
  await pool.end();
}
