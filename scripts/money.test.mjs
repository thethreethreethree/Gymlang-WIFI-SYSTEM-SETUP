/**
 * The money paths: POS sale and invoicing.
 *
 * 02-BACKEND-BLUEPRINT §3 — money is always an integer, never a float, because
 * "a rounding error in money is a bug a customer finds and remembers".
 * §4 — a finite resource means the check and the write are ONE transaction, and
 * a refusal must name what to do next.
 *
 * The oversell assertion below is written as the behaviour that SHOULD hold. If
 * it fails, that is a real defect being surfaced rather than argued about.
 */
import { withUser } from "../src/lib/db.ts";
import { signUp } from "../src/lib/auth.ts";

const stamp = Date.now();
let pass = 0, fail = 0;
const check = (n, ok, d = "") => {
  if (ok) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n}${d ? " — " + d : ""}`); }
};

const up = await signUp(`money-${stamp}@luduzo.test`, "a perfectly good password", "Money", `k-money-${stamp}`);
const OWNER = up.userId;
const org = await withUser(OWNER, async (db) =>
  db.one("select create_organization($1,$2) as id", ["Money Gym", `money-${stamp}`]));
const ORG = org?.id;
check("gym created", !!ORG);

/* ── a product priced in integer cents ──────────────────────────────────── */

const prod = await withUser(OWNER, async (db) =>
  db.one(`insert into products (organization_id,name,price_cents,currency,stock_quantity)
          values ($1,'Protein Shake',1999,'PHP',3) returning id, price_cents, stock_quantity`, [ORG]));
check("price stored as integer cents", prod?.price_cents === 1999, String(prod?.price_cents));
check("stock starts at 3", prod?.stock_quantity === 3);

/* ── a normal sale ──────────────────────────────────────────────────────── */

const sale = await withUser(OWNER, async (db) =>
  db.one("select record_sale($1,$2) as invoice_id", [prod.id, 2]));
check("record_sale returns an invoice", !!sale?.invoice_id);

const inv = await withUser(OWNER, async (db) =>
  db.one("select amount_cents, currency, status from invoices where id=$1", [sale.invoice_id]));
check("2 × 1999 = 3998, exactly", inv?.amount_cents === 3998, String(inv?.amount_cents));
check("the total is an integer, not a float", Number.isInteger(inv?.amount_cents));
check("currency carried from the product", inv?.currency === "PHP", inv?.currency);
check("a POS sale is marked paid immediately", inv?.status === "paid", inv?.status);

const afterSale = await withUser(OWNER, async (db) =>
  db.one("select stock_quantity from products where id=$1", [prod.id]));
check("stock decremented 3 → 1", afterSale?.stock_quantity === 1, String(afterSale?.stock_quantity));

const evt = await withUser(OWNER, async (db) =>
  db.one("select count(*)::int as n from events where organization_id=$1 and event_type='sale.recorded'", [ORG]));
check("a sale.recorded event was emitted", evt?.n === 1, String(evt?.n));

/* ── THE OVERSELL. 1 left; try to sell 5. ───────────────────────────────── */

let oversold = null, refusal = null;
try {
  oversold = await withUser(OWNER, async (db) =>
    db.one("select record_sale($1,$2) as invoice_id", [prod.id, 5]));
} catch (e) {
  refusal = e.message;
}

const afterOversell = await withUser(OWNER, async (db) =>
  db.one("select stock_quantity from products where id=$1", [prod.id]));

check("selling more than is in stock is REFUSED", refusal !== null,
      `it succeeded and left stock at ${afterOversell?.stock_quantity}`);
check("stock never goes negative", (afterOversell?.stock_quantity ?? 0) >= 0,
      `stock is ${afterOversell?.stock_quantity}`);
if (refusal) {
  check("the refusal names what to do next", /stock|available|only|remain/i.test(refusal), refusal);
}

/* ── invoicing: create, then mark paid ──────────────────────────────────── */

const manual = await withUser(OWNER, async (db) =>
  db.one(`insert into invoices (organization_id,amount_cents,currency,status)
          values ($1,250000,'PHP','open') returning id, amount_cents, status`, [ORG]));
check("an open invoice can be created", manual?.status === "open");
check("₱2,500.00 held as 250000 cents", manual?.amount_cents === 250000, String(manual?.amount_cents));

await withUser(OWNER, async (db) =>
  db.query("update invoices set status='paid', paid_at=now() where id=$1", [manual.id]));
const paid = await withUser(OWNER, async (db) =>
  db.one("select status, paid_at from invoices where id=$1", [manual.id]));
check("it can be marked paid", paid?.status === "paid" && !!paid?.paid_at);

/* ── a stranger cannot sell from this gym's till ────────────────────────── */

let denied = false;
try {
  await withUser("00000000-0000-4000-8000-000000000009", async (db) =>
    db.one("select record_sale($1,$2) as id", [prod.id, 1]));
} catch { denied = true; }
check("a non-member cannot record a sale", denied);

console.log(`\n${pass} passed, ${fail} failed`);
console.log(`cleanup-org=${ORG}`);
process.exit(fail ? 1 : 0);
