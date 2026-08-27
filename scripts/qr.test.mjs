/**
 * Gym QR codes — the day pass, end to end.
 *
 * The interesting assertions here are the ones about what a STRANGER can do,
 * because that is the whole premise: someone with no account, standing in a
 * doorway, scanning a code off a wall. Everything that person touches runs as
 * `anon`, so this drives it as `anon` too.
 *
 * Cleans up and verifies the cleanup (06-VERIFICATION §8).
 */
import { withUser, withAnon } from "../src/lib/db.ts";
import { signUp } from "../src/lib/auth.ts";
import { qrColorsFor, renderGymQr, contrastRatio, MIN_QR_CONTRAST } from "../src/lib/qr.ts";

const stamp = Date.now();
let pass = 0, fail = 0;
const check = (n, ok, d = "") => {
  if (ok) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n}${d ? " — " + d : ""}`); }
};

/* ── a gym with a brand ─────────────────────────────────────────────────── */

const up = await signUp(`qr-${stamp}@luduzo.test`, "a perfectly good password", "QR", `k-qr-${stamp}`);
const OWNER = up.userId;
const org = await withUser(OWNER, async (db) =>
  db.one("select create_organization($1,$2) as id", ["QR Gym", `qr-${stamp}`]));
const ORG = org?.id;
check("gym created", !!ORG);

await withUser(OWNER, async (db) =>
  db.query(
    "update organizations set settings = $2::jsonb where id = $1",
    [ORG, JSON.stringify({ brand_primary: "#f5c518", brand_secondary: "#161616", brand_background: "#0a0a0a" })],
  ));

// A location with a timezone, so the expiry assertion below means something.
await withUser(OWNER, async (db) =>
  db.query("insert into locations (organization_id,name,timezone) values ($1,'Main','Asia/Manila')", [ORG]));

/* ── the owner mints a code ─────────────────────────────────────────────── */

const t1 = await withUser(OWNER, async (db) =>
  db.one("select gym_qr_ensure($1,'day_pass',false) as token", [ORG]));
check("owner can create a day pass code", !!t1?.token && t1.token.length >= 32, t1?.token);

const t2 = await withUser(OWNER, async (db) =>
  db.one("select gym_qr_ensure($1,'day_pass',false) as token", [ORG]));
check("asking again returns the SAME code (idempotent, not a new poster)", t2?.token === t1.token);

/* ── a stranger, with no account ────────────────────────────────────────── */

const pub = await withAnon(async (db) =>
  db.one("select gym_name, settings from gym_qr_public($1)", [t1.token]));
check("a stranger can read the gym's name and brand", pub?.gym_name === "QR Gym", pub?.gym_name);

let leaked = false;
try {
  const rows = await withAnon(async (db) => db.query("select id, name from organizations"));
  leaked = rows.length > 0;
} catch { leaked = false; }
check("...but still sees NO organizations directly (RLS holds)", leaked === false);

const bogus = await withAnon(async (db) =>
  db.one("select gym_name from gym_qr_public($1)", ["not-a-real-token"]));
check("an invented token reveals nothing", bogus === null);

/* ── claiming ───────────────────────────────────────────────────────────── */

const claim = await withAnon(async (db) =>
  db.one("select pass_code, gym_name, expires_at from claim_day_pass($1,$2,$3)",
         [t1.token, "Walk In Wanda", "wanda@example.test"]));
check("a stranger can claim a day pass", !!claim?.pass_code, JSON.stringify(claim));
check("the code is short enough to read aloud", (claim?.pass_code ?? "").length === 8, claim?.pass_code);
check("the code avoids O/0/I/1 confusion", !/[O0I1l]/.test(claim?.pass_code ?? "x"), claim?.pass_code);
check("it expires in the future", new Date(claim.expires_at) > new Date());

const row = await withUser(OWNER, async (db) =>
  db.one("select guest_name, guest_email, status::text as status, host_member_id, metadata->>'source' as source from guest_passes where code=$1", [claim.pass_code]));
check("the gym sees the pass in its own list", row?.guest_name === "Walk In Wanda", JSON.stringify(row));
check("it is recorded as issued", row?.status === "issued", row?.status);
check("a walk-in has no host member", row?.host_member_id === null);
check("its source is recorded as the QR poster", row?.source === "qr_day_pass", row?.source);

let noName = false;
try {
  await withAnon(async (db) => db.one("select pass_code from claim_day_pass($1,$2,$3)", [t1.token, "", null]));
} catch { noName = true; }
check("claiming without a name is refused", noName);

/* ── rotation kills the old poster ──────────────────────────────────────── */

const t3 = await withUser(OWNER, async (db) =>
  db.one("select gym_qr_ensure($1,'day_pass',true) as token", [ORG]));
check("rotating produces a DIFFERENT code", t3?.token && t3.token !== t1.token);

const dead = await withAnon(async (db) =>
  db.one("select pass_code from claim_day_pass($1,$2,$3)", [t1.token, "Too Late Terry", null]));
check("the OLD poster stops working immediately", dead === null);

const alive = await withAnon(async (db) =>
  db.one("select pass_code from claim_day_pass($1,$2,$3)", [t3.token, "New Poster Nina", null]));
check("the new poster works", !!alive?.pass_code);

const history = await withUser(OWNER, async (db) =>
  db.one("select count(*)::int as n from gym_qr_codes where organization_id=$1", [ORG]));
check("the retired code is kept, not deleted (a claim stays traceable)", history?.n === 2, String(history?.n));

/* ── a stranger cannot mint codes ───────────────────────────────────────── */

let denied = false;
try {
  await withUser("00000000-0000-4000-8000-00000000000b", async (db) =>
    db.one("select gym_qr_ensure($1,'day_pass',false) as token", [ORG]));
} catch { denied = true; }
check("someone outside the gym cannot mint its codes", denied);

/* ── branding, and the contrast floor ───────────────────────────────────── */

const good = qrColorsFor({ brand_primary: "#f5c518", brand_secondary: "#161616", brand_background: "#0a0a0a" });
check("a gold-on-black gym gets a BRANDED code", good.branded === true);
check("...at a ratio above the floor", good.ratio >= MIN_QR_CONTRAST, String(good.ratio));

const bad = qrColorsFor({ brand_primary: "#EFEFEF", brand_secondary: "#F5F5F5", brand_background: "#FAFAFA" });
check("a washed-out palette falls back rather than shipping an unscannable code", bad.branded === false);
check("...and says why, in words a person can act on", /too close in brightness/i.test(bad.reason ?? ""));
check("the fallback is still high contrast", bad.ratio >= MIN_QR_CONTRAST, String(bad.ratio));

const rendered = await renderGymQr("https://example.test/pass/abc", { brand_secondary: "#161616" });
check("a PNG data URI is produced", rendered.dataUrl.startsWith("data:image/png;base64,"));
check("the render is big enough to print", rendered.dataUrl.length > 2000);
check("contrastRatio is order-independent",
      Math.abs(contrastRatio("#000000", "#FFFFFF") - contrastRatio("#FFFFFF", "#000000")) < 0.001);

console.log(`\n${pass} passed, ${fail} failed`);
console.log(`cleanup-org=${ORG}`);
process.exit(fail ? 1 : 0);
