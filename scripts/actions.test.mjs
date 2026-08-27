/**
 * Drive the SERVER ACTIONS — a gym's working day, through the live application.
 *
 * WHY THIS IS DIFFERENT FROM EVERY OTHER SUITE HERE. `test:box` proves the
 * database behaves when called correctly, and `test:modules` proves every page
 * renders. Neither one submits a form. Everything between the button and the
 * table — the 133 server actions — has been running in production untested,
 * and it is where every defect found so far actually lived: stock going
 * negative, an invented capacity, three sites reading an undefined user.email.
 *
 * HOW IT REACHES THEM. Server actions have no callable URL of their own, and
 * their ids are build-generated hashes. But Next renders those ids into the
 * page as `$ACTION_ID_<hash>` so a browser with JavaScript switched off can
 * still submit the form: a plain multipart POST to the page's own URL, with
 * that id as a field. This suite does exactly that, reading the ids from the
 * build's own server-reference-manifest so they can never drift from the code.
 *
 * That is not a simulation of the action layer. It is the action layer, over
 * HTTPS, through nginx, through the middleware, with a real session cookie.
 *
 * WHAT A FAILURE LOOKS LIKE. These actions report problems by redirecting with
 * ?error=<message>, so the redirect target IS the result. A 303 to a clean path
 * is success; a 303 carrying ?error= is the action refusing, and the message is
 * the one a real user would have read.
 */
import { createRequire } from "node:module";
import { withUser } from "../src/lib/db.ts";
import { signUp, signIn, SESSION_COOKIE } from "../src/lib/auth.ts";

const BASE = (process.argv[2] || "https://luduzo.snapaweb.com").replace(/\/$/, "");
const require = createRequire(import.meta.url);
const manifest = require("../.next/server/server-reference-manifest.json").node;

const stamp = Date.now();
let pass = 0, fail = 0;
const check = (n, ok, d = "") => {
  if (ok) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n}${d ? " — " + d : ""}`); }
};

/* ── resolving an action to a URL and an id ─────────────────────────────── */

const byName = new Map();
for (const [id, v] of Object.entries(manifest)) {
  const route = Object.keys(v.workers ?? {})[0] ?? "";
  const w = Object.values(v.workers ?? {})[0] ?? {};
  if (w.exportedName && !byName.has(w.exportedName)) byName.set(w.exportedName, { id, route });
}
const urlFor = (route) =>
  "/" + route.replace(/^app\//, "").replace(/\((app|auth)\)\//g, "").replace(/\/page$/, "");

/**
 * Submit one server action the way a no-JavaScript browser would.
 * Returns { status, location, error } where `error` is the message the user
 * would have seen, pulled out of the redirect the action chose.
 */
async function submit(actionName, fields, cookie) {
  const act = byName.get(actionName);
  if (!act) throw new Error(`no server action named ${actionName} in the build manifest`);

  const fd = new FormData();
  fd.set(`$ACTION_ID_${act.id}`, "");
  for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== null) fd.set(k, String(v));

  const res = await fetch(BASE + urlFor(act.route), {
    method: "POST",
    redirect: "manual",
    // Next refuses a server action whose Origin does not match its Host. That
    // is CSRF protection, and sending it here is what a browser does too.
    headers: { cookie, origin: BASE },
    body: fd,
  });
  const location = res.headers.get("location") ?? "";
  const q = location.includes("?") ? new URLSearchParams(location.split("?")[1]) : new URLSearchParams();
  return { status: res.status, location, error: q.get("error") };
}

/* ── two gyms, so cross-tenant behaviour can be driven, not assumed ─────── */

async function makeGym(tag, name) {
  const email = `act-${tag}-${stamp}@luduzo.test`;
  const password = "a perfectly good password";
  const up = await signUp(email, password, tag, `k-a${tag}-${stamp}`);
  const org = (await withUser(up.userId, async (d) =>
    d.one("select create_organization($1,$2) as id", [name, `act-${tag}-${stamp}`]))).id;
  await withUser(up.userId, async (d) =>
    d.query("insert into locations (organization_id,name,timezone) values ($1,'Main','Asia/Manila')", [org]));
  const sess = await signIn(email, password, `k-a${tag}s-${stamp}`);
  if (!sess.ok) throw new Error(`could not sign in as ${tag}: ${sess.error}`);
  return { userId: up.userId, org, cookie: `${SESSION_COOKIE}=${sess.cookie.value}` };
}

const A = await makeGym("a", "Actions Gym");
const B = await makeGym("b", "Rival Gym");
check("two gyms exist, both signed in", !!A.org && !!B.org);

const asA = (sql, params) => withUser(A.userId, async (d) => d.query(sql, params));
const oneA = (sql, params) => withUser(A.userId, async (d) => d.one(sql, params));

/* ── 1. a member joins ──────────────────────────────────────────────────── */

let r = await submit("createMember", {
  organization_id: A.org, first_name: "Ada", last_name: "Lovelace",
  email: `ada-${stamp}@luduzo.test`, phone: "+639170000001",
}, A.cookie);
check("createMember succeeds", r.status === 303 && !r.error, r.error ?? `status ${r.status}`);

const member = await oneA("select id, first_name, status::text as status from members where organization_id=$1", [A.org]);
check("...and the member is really in the database", member?.first_name === "Ada", JSON.stringify(member));

r = await submit("createMember", { organization_id: A.org, first_name: "", last_name: "" }, A.cookie);
check("createMember refuses a member with no name", !!r.error, "it was accepted");
const stillOne = await oneA("select count(*)::int n from members where organization_id=$1", [A.org]);
check("...and created nothing", stillOne?.n === 1, `${stillOne?.n} members`);

/* ── 2. a plan, and a subscription ──────────────────────────────────────── */

r = await submit("createPlan", {
  organization_id: A.org, name: "Monthly", description: "", interval: "month", price: "1500",
}, A.cookie);
check("createPlan succeeds", r.status === 303 && !r.error, r.error ?? `status ${r.status}`);
const plan = await oneA("select id, name, price_cents from plans where organization_id=$1", [A.org]);
check("...and the price is stored in CENTS, not pesos", plan?.price_cents === 150000, String(plan?.price_cents));

r = await submit("assignSubscription", { organization_id: A.org, member_id: member.id, plan_id: plan.id }, A.cookie);
check("assignSubscription succeeds", r.status === 303 && !r.error, r.error ?? `status ${r.status}`);
const sub = await oneA("select status::text as status from subscriptions where member_id=$1", [member.id]);
check("...and the member is actually subscribed", sub?.status === "active", JSON.stringify(sub));

/* ── 3. the member turns up ─────────────────────────────────────────────── */

r = await submit("checkInMember", { organization_id: A.org, member_id: member.id }, A.cookie);
check("checkInMember succeeds", r.status === 303 && !r.error, r.error ?? `status ${r.status}`);
const ci = await oneA("select count(*)::int n from checkins where member_id=$1", [member.id]);
check("...and the visit is recorded", ci?.n === 1, `${ci?.n} check-ins`);

/* ── 4. the shop, and the thing that used to go negative ────────────────── */

r = await submit("createProduct", {
  organization_id: A.org, name: "Protein Bar", sku: `BAR-${stamp}`, price: "120", stock: "3", reorder_level: "1",
}, A.cookie);
check("createProduct succeeds", r.status === 303 && !r.error, r.error ?? `status ${r.status}`);
const product = await oneA("select id, stock_quantity from products where organization_id=$1", [A.org]);
check("...with the stock it was given", product?.stock_quantity === 3, String(product?.stock_quantity));

r = await submit("recordSale", { product_id: product.id, quantity: "2" }, A.cookie);
check("recordSale succeeds", r.status === 303 && !r.error, r.error ?? `status ${r.status}`);
const afterSale = await oneA("select stock_quantity from products where id=$1", [product.id]);
check("...and stock came DOWN by exactly what was sold", afterSale?.stock_quantity === 1, String(afterSale?.stock_quantity));
const paidInv = await oneA(
  "select count(*)::int n from invoices where organization_id=$1 and status='paid'", [A.org]);
check("...and the sale produced a paid invoice", paidInv?.n === 1, `${paidInv?.n}`);

r = await submit("recordSale", { product_id: product.id, quantity: "9" }, A.cookie);
check("recordSale REFUSES to oversell (0066, through the real button this time)", !!r.error, "it oversold");
check("...and the refusal names what is actually left", /1|left|stock/i.test(r.error ?? ""), r.error ?? "");
const notNegative = await oneA("select stock_quantity from products where id=$1", [product.id]);
check("...and stock never went negative", notNegative?.stock_quantity === 1, String(notNegative?.stock_quantity));

/* ── 5. money ───────────────────────────────────────────────────────────── */

r = await submit("createInvoice", { organization_id: A.org, amount: "500", due_date: "2026-12-31" }, A.cookie);
check("createInvoice succeeds", r.status === 303 && !r.error, r.error ?? `status ${r.status}`);
const inv = await oneA(
  "select id, amount_cents, status::text as status from invoices where organization_id=$1 and status<>'paid' order by created_at desc limit 1", [A.org]);
check("...for the right amount, in cents", inv?.amount_cents === 50000, String(inv?.amount_cents));

r = await submit("markInvoicePaid", { id: inv.id }, A.cookie);
check("markInvoicePaid succeeds", r.status === 303 && !r.error, r.error ?? `status ${r.status}`);
const paid = await oneA("select status::text as status, paid_at is not null as stamped from invoices where id=$1", [inv.id]);
check("...and the invoice is paid AND time-stamped", paid?.status === "paid" && paid?.stamped === true, JSON.stringify(paid));

/* ── 6. the front desk ──────────────────────────────────────────────────── */

r = await submit("createLead", {
  organization_id: A.org, name: "Walk In Wendy", email: `wendy-${stamp}@luduzo.test`, phone: "", source: "walk_in",
}, A.cookie);
check("createLead succeeds", r.status === 303 && !r.error, r.error ?? `status ${r.status}`);

r = await submit("createTask", { organization_id: A.org, title: "Re-rack the plates", priority: "high" }, A.cookie);
check("createTask succeeds", r.status === 303 && !r.error, r.error ?? `status ${r.status}`);
const task = await oneA("select id, status::text as status from tasks where organization_id=$1", [A.org]);
r = await submit("updateTaskStatus", { id: task.id, status: "done" }, A.cookie);
check("updateTaskStatus succeeds", r.status === 303 && !r.error, r.error ?? `status ${r.status}`);
const doneTask = await oneA("select status::text as status from tasks where id=$1", [task.id]);
check("...and the task is actually done", doneTask?.status === "done", doneTask?.status);

/* ── 7. THE ONE THAT MATTERS: the rival gym ─────────────────────────────── */
/* Every assertion above proves the action works. These prove it does not work
   for the wrong person — driven through the same HTTP door, not asserted about
   RLS in the abstract. */

r = await submit("markInvoicePaid", { id: inv.id }, B.cookie);
const stillPaidBy = await oneA("select status::text as status from invoices where id=$1", [inv.id]);
check("a rival gym cannot touch another gym's invoice", stillPaidBy?.status === "paid", "it was altered");

r = await submit("adjustStock", { id: product.id, stock_quantity: "999" }, B.cookie);
const stockAfterRival = await oneA("select stock_quantity from products where id=$1", [product.id]);
check("a rival gym cannot restock another gym's shelf", stockAfterRival?.stock_quantity === 1, String(stockAfterRival?.stock_quantity));

r = await submit("recordSale", { product_id: product.id, quantity: "1" }, B.cookie);
const stockAfterRivalSale = await oneA("select stock_quantity from products where id=$1", [product.id]);
check("a rival gym cannot sell another gym's stock", stockAfterRivalSale?.stock_quantity === 1, String(stockAfterRivalSale?.stock_quantity));

r = await submit("updateTaskStatus", { id: task.id, status: "open" }, B.cookie);
const taskAfterRival = await oneA("select status::text as status from tasks where id=$1", [task.id]);
check("a rival gym cannot reopen another gym's task", taskAfterRival?.status === "done", taskAfterRival?.status);

r = await submit("checkInMember", { organization_id: A.org, member_id: member.id }, B.cookie);
const ciAfterRival = await oneA("select count(*)::int n from checkins where member_id=$1", [member.id]);
check("a rival gym cannot check in another gym's member", ciAfterRival?.n === 1, `${ciAfterRival?.n} check-ins`);

r = await submit("createMember", { organization_id: A.org, first_name: "Mole", last_name: "Planted" }, B.cookie);
const membersAfterRival = await oneA("select count(*)::int n from members where organization_id=$1", [A.org]);
check("a rival gym cannot plant a member in another gym", membersAfterRival?.n === 1, `${membersAfterRival?.n} members`);

r = await submit("deleteMember", { id: member.id, organization_id: A.org }, B.cookie);
const memberSurvives = await oneA("select count(*)::int n from members where id=$1", [member.id]);
check("a rival gym cannot delete another gym's member", memberSurvives?.n === 1, "the member was deleted");

/* ── 8. with no session at all ──────────────────────────────────────────── */

r = await submit("createMember", { organization_id: A.org, first_name: "Ghost", last_name: "Nobody" }, "");
check("a caller with NO session cannot create a member", r.status === 307 || !!r.error, `status ${r.status} -> ${r.location}`);
const membersAfterAnon = await oneA("select count(*)::int n from members where organization_id=$1", [A.org]);
check("...and nothing was created", membersAfterAnon?.n === 1, `${membersAfterAnon?.n} members`);

r = await submit("recordSale", { product_id: product.id, quantity: "1" }, "");
const stockAfterAnon = await oneA("select stock_quantity from products where id=$1", [product.id]);
check("a caller with NO session cannot take stock", stockAfterAnon?.stock_quantity === 1, String(stockAfterAnon?.stock_quantity));

/* ── 9. EVERY action, given rubbish ─────────────────────────────────────── */
/* The twenty actions above were driven properly. These are driven badly, on
 * purpose, and the only thing asserted is that none of them CRASHES.
 *
 * A 500 is not "the input was invalid" — the actions signal that by redirecting
 * with ?error=. A 500 is an exception nobody caught: a missing null check, an
 * unhandled parse, a query built from an empty string. It is a real defect no
 * matter how silly the input was, because a real user WILL submit a half-empty
 * form, and what they must get is a sentence naming what is missing, not a
 * blank error page.
 *
 * Everything runs as gym A's owner, so a crash cannot be mistaken for a
 * permission refusal. Destructive names are driven too — the point is what
 * happens when they are called with nothing — and gym A is erased afterwards. */

const skip = new Set([
  "signout", "portalSignOut", "clearSessionCookie", // would end the session mid-suite
  "login", "signup", "requestReset", "submitReset",  // pre-session, covered by test:authflow
]);

const crashed = [];
let driven = 0;
for (const [name, act] of byName) {
  if (skip.has(name)) continue;
  driven++;
  try {
    const fd = new FormData();
    fd.set(`$ACTION_ID_${act.id}`, "");
    // One plausible field, so the action gets past "nothing at all" and into
    // its real body, where the interesting failures live.
    fd.set("organization_id", A.org);
    const res = await fetch(BASE + urlFor(act.route), {
      method: "POST", redirect: "manual",
      headers: { cookie: A.cookie, origin: BASE }, body: fd,
    });
    if (res.status >= 500) crashed.push(`${name} -> ${res.status}`);
  } catch (err) {
    crashed.push(`${name} (request failed: ${err instanceof Error ? err.message : err})`);
  }
}

check(`all ${driven} server actions survive a half-empty form without crashing`,
      crashed.length === 0, crashed.join("; "));

console.log(`\n${pass} passed, ${fail} failed`);
console.log(`cleanup-org=${A.org},${B.org}`);
process.exit(fail ? 1 : 0);
