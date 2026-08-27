/**
 * Drive LUDUZO in a real browser, at desktop and phone width.
 *
 * WHAT THIS REACHES THAT NOTHING ELSE DOES.
 * `test:modules` fetches each page with a cookie it minted in code. That proves
 * the server renders. It cannot tell you whether a human can sign in, because it
 * never typed anything into the form; it cannot see a React error that only
 * happens after hydration; and it has no idea what the page looks like on a
 * phone, which is where a gym's front desk actually uses it.
 *
 * So this signs in the way a person does — types the email, types the password,
 * clicks the button — and then walks every dashboard page twice, once at 1280px
 * and once at 390px.
 *
 * WHAT IT WATCHES FOR, beyond "did it load":
 *   - console errors, which is where hydration mismatches and failed client
 *     fetches surface and where nothing server-side can see them
 *   - the error boundary rendering after hydration
 *   - HORIZONTAL OVERFLOW at phone width. This is the single most common real
 *     mobile defect and it is invisible to every other suite here: the page
 *     returns 200, the content is all present, and the user has to scroll
 *     sideways to reach half of it.
 *   - images that failed to load
 *
 * HONEST LIMIT, stated because it would otherwise be assumed away: this is not
 * a human. It cannot tell you whether a screen makes sense, whether the wording
 * is right, or whether the workflow matches how a gym actually runs. It catches
 * the mechanical failures so that a person's attention is free for the
 * judgement ones.
 *
 * Playwright lives in /home/deploy/e2e, deliberately outside the app's
 * dependency tree, so a deploy never has to install or download it.
 */
import { createRequire } from "node:module";
import { withUser } from "../src/lib/db.ts";
import { signUp } from "../src/lib/auth.ts";

const BASE = (process.argv[2] || "https://luduzo.snapaweb.com").replace(/\/$/, "");
const PW_PATH = process.env.PLAYWRIGHT_PATH || "/home/deploy/e2e/node_modules/playwright";

let chromium;
try {
  chromium = createRequire(import.meta.url)(PW_PATH).chromium;
} catch {
  console.log(`  playwright is not installed at ${PW_PATH}`);
  console.log("  install it with:  mkdir -p /home/deploy/e2e && cd /home/deploy/e2e && npm i playwright && npx playwright install chromium");
  process.exit(1);
}

const stamp = Date.now();
let pass = 0, fail = 0;
const check = (n, ok, d = "") => {
  if (ok) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n}${d ? " — " + d : ""}`); }
};

/* ── a real account with a real gym ─────────────────────────────────────── */

const email = `browser-${stamp}@luduzo.test`;
const password = "a perfectly good password";
const up = await signUp(email, password, "Browser", `k-b-${stamp}`);
const ORG = (await withUser(up.userId, async (d) =>
  d.one("select create_organization($1,$2) as id", ["Browser Gym", `browser-${stamp}`]))).id;
await withUser(up.userId, async (d) => {
  await d.query("insert into locations (organization_id,name,timezone) values ($1,'Main','Asia/Manila')", [ORG]);
  await d.query("insert into members (organization_id,first_name,last_name,status) values ($1,'Bea','Browser','active')", [ORG]);
});

const browser = await chromium.launch();

/* ── sign in the way a person does ──────────────────────────────────────── */

const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();

await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
check("the sign-in page loads in a real browser", /sign in/i.test(await page.title()), await page.title());

await page.fill('input[type="email"], input[name="email"]', email);
await page.fill('input[type="password"], input[name="password"]', password);
// Selected by the words a person reads, not by an attribute. The login form has
// TWO submit buttons — "Sign in" and "Create account" — told apart only by
// their formAction, and neither carries type="submit". Clicking the wrong one
// would have created a second account instead of signing in.
await Promise.all([
  page.waitForURL((u) => !/\/login/.test(u.toString()), { timeout: 30_000 }).catch(() => {}),
  page.getByRole("button", { name: /^sign in$/i }).click(),
]);

const landedOn = new URL(page.url()).pathname;
check("typing real credentials and clicking Sign in gets you IN", !/\/login/.test(landedOn), `still on ${landedOn}`);

if (/\/login/.test(landedOn)) {
  const msg = await page.locator("body").innerText().catch(() => "");
  console.log(`  page said: ${msg.slice(0, 200).replace(/\s+/g, " ")}`);
  await browser.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(1);
}

/* ── walk the dashboard at both widths ──────────────────────────────────── */

const ROUTES = [
  "/dashboard", "/dashboard/members", "/dashboard/checkins", "/dashboard/classes",
  "/dashboard/invoices", "/dashboard/pos", "/dashboard/inventory", "/dashboard/reports",
  "/dashboard/settings", "/dashboard/staff", "/dashboard/qr-codes", "/dashboard/admin",
  "/dashboard/analytics", "/dashboard/leads", "/dashboard/plans", "/dashboard/appointments",
];

async function walk(label, width, height) {
  const c = await browser.newContext({
    viewport: { width, height },
    storageState: await ctx.storageState(),
  });
  const p = await c.newPage();

  const consoleErrors = [];
  const overflowing = [];
  const boundaries = [];
  const brokenImages = [];

  p.on("console", (m) => {
    if (m.type() !== "error") return;
    const t = m.text();
    // Browser extensions and favicon noise are not the application's problem.
    if (/favicon|ERR_INTERNET_DISCONNECTED/i.test(t)) return;
    consoleErrors.push(`${new URL(p.url()).pathname}: ${t.slice(0, 140)}`);
  });

  for (const route of ROUTES) {
    try {
      await p.goto(BASE + route, { waitUntil: "networkidle", timeout: 30_000 });
    } catch {
      // networkidle can time out on a page that polls; the load itself is what
      // matters, so fall back rather than calling a working page broken.
      await p.goto(BASE + route, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
    }

    const body = await p.locator("body").innerText().catch(() => "");
    if (/Something went wrong/i.test(body)) boundaries.push(route);

    // The measurement that matters on a phone: is anything wider than the
    // window? A few pixels is rounding; 4 or more is a user scrolling sideways.
    const overflow = await p.evaluate(() =>
      Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth));
    if (overflow > 4) overflowing.push(`${route} (+${overflow}px)`);

    const broken = await p.evaluate(() =>
      [...document.images].filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.currentSrc || i.src).slice(0, 3));
    if (broken.length) brokenImages.push(`${route}: ${broken.join(", ")}`);
  }

  check(`${label}: no page renders the error boundary`, boundaries.length === 0, boundaries.join(", "));
  check(`${label}: no page scrolls sideways`, overflowing.length === 0, overflowing.join(", "));
  check(`${label}: no broken images`, brokenImages.length === 0, brokenImages.join("; "));
  check(`${label}: no console errors`, consoleErrors.length === 0, [...new Set(consoleErrors)].slice(0, 4).join(" | "));

  await c.close();
}

await walk("desktop 1280px", 1280, 900);
await walk("phone 390px", 390, 844);

/* ── one real interaction, not just a page load ─────────────────────────── */

const p2 = await ctx.newPage();
await p2.goto(`${BASE}/dashboard/members`, { waitUntil: "domcontentloaded" });
const seesMember = await p2.locator("body").innerText().then((t) => /Bea/.test(t)).catch(() => false);
check("a seeded member is actually visible on the members page", seesMember);

await p2.goto(`${BASE}/dashboard`, { waitUntil: "domcontentloaded" });
const navLinks = await p2.locator('a[href^="/dashboard"]').count();
check("the dashboard offers navigation to other pages", navLinks > 3, `${navLinks} links`);

await browser.close();

console.log(`\n${pass} passed, ${fail} failed`);
console.log(`cleanup-org=${ORG}`);
process.exit(fail ? 1 : 0);
