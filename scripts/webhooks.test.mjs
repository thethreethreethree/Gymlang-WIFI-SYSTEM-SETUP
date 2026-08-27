/**
 * Webhook delivery — and mostly, the firewall in front of it.
 *
 * The proportions here are deliberate. Sending JSON to a URL is easy and boring.
 * The part that can hurt someone is that a gym owner types the URL and OUR server
 * makes the request, from inside the network where PostgREST is bound to
 * loopback precisely because it is meant to be unreachable. So most of these
 * assertions are addresses we must refuse.
 *
 * Cleans up and verifies the cleanup (06-VERIFICATION §8).
 */
import { withUser } from "../src/lib/db.ts";
import { signUp } from "../src/lib/auth.ts";
import {
  checkWebhookUrl, resolveWebhookTarget, blockedReason,
  signPayload, verifySignature, backoffSeconds, isPermanent,
  deliver, MAX_ATTEMPTS,
} from "../src/lib/webhooks.ts";

const stamp = Date.now();
let pass = 0, fail = 0;
const check = (n, ok, d = "") => {
  if (ok) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n}${d ? " — " + d : ""}`); }
};

/* ── the addresses that must never be reachable ─────────────────────────── */

const MUST_BLOCK = [
  ["127.0.0.1", "loopback — PostgREST and Postgres both listen here"],
  ["127.0.0.53", "all of 127/8, not just .1"],
  ["0.0.0.0", "this host"],
  ["10.1.2.3", "private 10/8"],
  ["172.16.0.1", "private 172.16/12"],
  ["172.31.255.254", "the far end of 172.16/12"],
  ["192.168.1.1", "private 192.168/16"],
  ["169.254.169.254", "cloud metadata"],
  ["100.64.0.1", "carrier-grade NAT"],
  ["224.0.0.1", "multicast"],
  ["255.255.255.255", "broadcast"],
  ["::1", "IPv6 loopback"],
  ["fd00::1", "IPv6 unique-local"],
  ["fe80::1", "IPv6 link-local"],
  ["::ffff:127.0.0.1", "loopback wearing an IPv6 hat"],
  ["::ffff:7f00:1", "the same thing written in hex"],
  ["2002:a00:1::", "6to4, which embeds a private v4 address"],
];
for (const [ip, why] of MUST_BLOCK) {
  check(`${ip} is refused (${why})`, blockedReason(ip) !== null);
}

const MUST_ALLOW = ["1.1.1.1", "93.184.216.34", "172.15.0.1", "172.32.0.1", "2606:4700::1111"];
for (const ip of MUST_ALLOW) {
  check(`${ip} is allowed`, blockedReason(ip) === null, blockedReason(ip) ?? "");
}
check("172.15/16 and 172.32/16 are NOT private — the boundary is checked, not assumed",
      blockedReason("172.15.0.1") === null && blockedReason("172.32.0.1") === null);

/* ── the url form ───────────────────────────────────────────────────────── */

check("a normal https url is accepted", checkWebhookUrl("https://hooks.example.com/luduzo").ok);
check("http is refused", !checkWebhookUrl("http://hooks.example.com/x").ok);
check("...and the refusal explains WHY, in the owner's terms",
      /member data/i.test(checkWebhookUrl("http://hooks.example.com/x").error ?? ""));
check("localhost is refused by name", !checkWebhookUrl("https://localhost/x").ok);
check("a .internal name is refused", !checkWebhookUrl("https://vault.internal/x").ok);
check("a bare literal loopback is refused", !checkWebhookUrl("https://127.0.0.1/x").ok);
check("a bracketed IPv6 loopback is refused", !checkWebhookUrl("https://[::1]/x").ok);
check("an odd port is refused", !checkWebhookUrl("https://example.com:3114/x").ok);
check("port 443 written out is fine", checkWebhookUrl("https://example.com:443/x").ok);
check("credentials in the url are refused", !checkWebhookUrl("https://user:pw@example.com/x").ok);
check("a hostname with no dot is refused", !checkWebhookUrl("https://intranet/x").ok);
check("nonsense is refused without throwing", !checkWebhookUrl("not a url").ok);
check("file:// is refused", !checkWebhookUrl("file:///etc/passwd").ok);

/* ── the delivery-time check does DNS, not just shape ───────────────────── */

const unresolvable = await resolveWebhookTarget("https://nothing.example.invalid/x");
check("a name that does not resolve is refused at delivery time", !unresolvable.ok);

const posted = await deliver("https://127.0.0.1/hook", "s", { a: 1 });
check("deliver() itself refuses a blocked target — the guard is not only in the form",
      posted.ok === false && /this server itself/.test(posted.error ?? ""), posted.error ?? "");

/* ── the signature ──────────────────────────────────────────────────────── */

const body = JSON.stringify({ type: "checkin.created", id: 7 });
const now = Math.floor(Date.now() / 1000);
const sig = signPayload("shhh", body, now);
check("a signature carries the timestamp it was signed with", /^t=\d+,v1=[0-9a-f]{64}$/.test(sig), sig);
check("a receiver with the secret can verify it", verifySignature("shhh", body, sig));
check("a different secret does not verify", !verifySignature("wrong", body, sig));
check("a tampered body does not verify", !verifySignature("shhh", body.replace("7", "8"), sig));
check("an OLD signature does not verify — a captured payload cannot be replayed",
      !verifySignature("shhh", body, signPayload("shhh", body, now - 4000)));
check("a malformed header does not verify", !verifySignature("shhh", body, "garbage"));

/* ── retry policy ───────────────────────────────────────────────────────── */

check("backoff grows", backoffSeconds(0) < backoffSeconds(2) && backoffSeconds(2) < backoffSeconds(4));
check("backoff is capped, not unbounded", backoffSeconds(50) === backoffSeconds(4));
check("a 404 is permanent — the receiver understood and said no", isPermanent(404));
check("a 429 is NOT permanent — that is 'slow down', not 'never'", !isPermanent(429));
check("a 408 is NOT permanent", !isPermanent(408));
check("a 500 is NOT permanent — their server is having a moment", !isPermanent(500));
check("no status at all (a timeout) is not permanent", !isPermanent(undefined));

/* ── the queue, driven for real ─────────────────────────────────────────── */

const up = await signUp(`hook-${stamp}@luduzo.test`, "a perfectly good password", "Hook", `k-hk-${stamp}`);
const OWNER = up.userId;
const org = await withUser(OWNER, async (db) =>
  db.one("select create_organization($1,$2) as id", ["Hook Gym", `hook-${stamp}`]));
const ORG = org?.id;
check("gym created", !!ORG);

const hook = await withUser(OWNER, async (db) =>
  db.one(`insert into webhooks (organization_id,url,event_types,secret,active)
          values ($1,'https://hooks.example.com/luduzo',array['member.created']::text[],'sec',true)
          returning id`, [ORG]));
check("an owner can register a webhook", !!hook?.id);

await withUser(OWNER, async (db) =>
  db.query(`insert into events (organization_id,actor_id,event_type,subject_type,payload)
            values ($1,$2,'member.created','member','{"name":"Ada"}'::jsonb)`, [ORG, OWNER]));

const queued = await withUser(OWNER, async (db) =>
  db.query("select event_type, status::text as status, attempts, payload from webhook_deliveries where organization_id=$1", [ORG]));
check("an event the webhook asked for is QUEUED, not sent inline", queued.length === 1, `${queued.length} queued`);
check("it starts pending with no attempts", queued[0]?.status === "pending" && queued[0]?.attempts === 0);
check("the payload carries the event, not just its id", queued[0]?.payload?.payload?.name === "Ada", JSON.stringify(queued[0]?.payload));

await withUser(OWNER, async (db) =>
  db.query(`insert into events (organization_id,actor_id,event_type,subject_type,payload)
            values ($1,$2,'invoice.paid','invoice','{}'::jsonb)`, [ORG, OWNER]));
const after = await withUser(OWNER, async (db) =>
  db.one("select count(*)::int as n from webhook_deliveries where organization_id=$1", [ORG]));
check("an event it did NOT subscribe to is not queued", after?.n === 1, String(after?.n));

await withUser(OWNER, async (db) => db.query("update webhooks set active=false where id=$1", [hook.id]));
await withUser(OWNER, async (db) =>
  db.query(`insert into events (organization_id,actor_id,event_type,subject_type,payload)
            values ($1,$2,'member.created','member','{}'::jsonb)`, [ORG, OWNER]));
const off = await withUser(OWNER, async (db) =>
  db.one("select count(*)::int as n from webhook_deliveries where organization_id=$1", [ORG]));
check("switching a webhook off stops the queue immediately", off?.n === 1, String(off?.n));

/* ── other gyms ─────────────────────────────────────────────────────────── */

const stranger = await withUser("00000000-0000-4000-8000-00000000000d", async (db) =>
  db.query("select id from webhook_deliveries where organization_id=$1", [ORG]));
check("another gym cannot read this gym's delivery log", stranger.length === 0, `saw ${stranger.length}`);

const other = await signUp(`hook2-${stamp}@luduzo.test`, "a perfectly good password", "Two", `k-hk2-${stamp}`);
const org2 = await withUser(other.userId, async (db) =>
  db.one("select create_organization($1,$2) as id", ["Other Gym", `hook2-${stamp}`]));
await withUser(other.userId, async (db) =>
  db.query(`insert into events (organization_id,actor_id,event_type,subject_type,payload)
            values ($1,$2,'member.created','member','{}'::jsonb)`, [org2.id, other.userId]));
const cross = await withUser(OWNER, async (db) =>
  db.one("select count(*)::int as n from webhook_deliveries where organization_id=$1", [ORG]));
check("another gym's event does NOT fire this gym's webhook", cross?.n === 1, String(cross?.n));

check("the retry ceiling is a real number, not infinity", MAX_ATTEMPTS >= 3 && MAX_ATTEMPTS <= 10);

console.log(`\n${pass} passed, ${fail} failed`);
console.log(`cleanup-org=${ORG},${org2?.id}`);
process.exit(fail ? 1 : 0);
