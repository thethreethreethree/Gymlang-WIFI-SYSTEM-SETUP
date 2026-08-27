/**
 * Drive every dashboard module as a signed-in owner, against the live server.
 *
 * WHY THIS EXISTS. `test:box` proves the database behaves — RLS, money, races,
 * erasure. `smoke:routes` proves the auth gate holds for someone with no cookie.
 * Neither one has ever loaded a dashboard page as an actual signed-in user, so
 * roughly forty modules had never been executed end to end even once. Every
 * module that HAS been driven by hand produced a real defect (negative stock, an
 * invented capacity, three sites reading a user.email that was undefined), which
 * is the reason to stop hand-driving them.
 *
 * WHAT IT CATCHES: a page that throws on render, a query naming a column that
 * migrations removed, an RLS policy that denies the owner their own data, a
 * missing await, a redirect loop. Layer 2 of §1.5.1 — "does it actually work"
 * when invoked the way a real user invokes it, not "does the unit test pass".
 *
 * WHAT IT DOES NOT CATCH, stated plainly: anything that only happens after a
 * click. A page can render perfectly and its form action still be broken, and
 * this suite would call it green. It is a floor, not a ceiling.
 *
 * The route list is READ FROM DISK, not typed out here, so a module added
 * tomorrow is covered tomorrow rather than quietly missed.
 */
import { readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { withUser } from "../src/lib/db.ts";
import { signUp, signIn, SESSION_COOKIE } from "../src/lib/auth.ts";

const BASE = (process.argv[2] || "https://luduzo.snapaweb.com").replace(/\/$/, "");
const stamp = Date.now();
let pass = 0, fail = 0;
const check = (n, ok, d = "") => {
  if (ok) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n}${d ? " — " + d : ""}`); }
};

/* ── an owner with a gym that is not empty ──────────────────────────────── */

const email = `modules-${stamp}@luduzo.test`;
const password = "a perfectly good password";
const up = await signUp(email, password, "Modules", `k-mod-${stamp}`);
const OWNER = up.userId;

const ORG = (await withUser(OWNER, async (db) =>
  db.one("select create_organization($1,$2) as id", ["Modules Gym", `modules-${stamp}`]))).id;

// Seeded deliberately: an entirely empty gym exercises only empty states, and an
// empty state is the one path least likely to touch the queries that break.
await withUser(OWNER, async (db) => {
  await db.query("insert into locations (organization_id,name,timezone) values ($1,'Main','Asia/Manila')", [ORG]);
  await db.query(
    "insert into members (organization_id,first_name,last_name,status,email) values ($1,'Test','Member','active',$2)",
    [ORG, `member-${stamp}@luduzo.test`]);
});

const session = await signIn(email, password, `k-mod-sess-${stamp}`);
check("the test owner can sign in", session.ok === true, session.ok ? "" : session.error);
if (!session.ok) { console.log("\ncannot continue without a session"); process.exit(1); }
const COOKIE = `${SESSION_COOKIE}=${session.cookie.value}`;

/* ── every module directory on disk ─────────────────────────────────────── */

const here = path.dirname(fileURLToPath(import.meta.url));
const dashDir = path.join(here, "..", "src", "app", "(app)", "dashboard");
const entries = await readdir(dashDir, { withFileTypes: true });
const modules = entries
  .filter((e) => e.isDirectory() && !e.name.startsWith("[") && !e.name.startsWith("_"))
  .map((e) => e.name)
  .sort();

check(`found ${modules.length} dashboard modules on disk`, modules.length >= 30, String(modules.length));

const routes = ["/dashboard", ...modules.map((m) => `/dashboard/${m}`), "/portal", "/portal/book", "/portal/pass"];

/* ── drive them ─────────────────────────────────────────────────────────── */

const broken = [];
for (const route of routes) {
  let res, body = "";
  try {
    res = await fetch(`${BASE}${route}`, {
      redirect: "manual",
      headers: { cookie: COOKIE, accept: "text/html" },
    });
    body = await res.text();
  } catch (err) {
    check(route, false, err instanceof Error ? err.message : String(err));
    broken.push(route);
    continue;
  }

  const loc = res.headers.get("location") ?? "";
  // A redirect to /login means the session was not honoured — that is a failure,
  // not a pass. A redirect anywhere else is a page legitimately sending the user
  // on (onboarding, a canonical path) and is fine.
  if (res.status >= 300 && res.status < 400) {
    const toLogin = /\/login/.test(loc);
    check(`${route} -> ${res.status} ${loc}`, !toLogin, toLogin ? "signed-in user bounced to login" : "");
    if (toLogin) broken.push(route);
    continue;
  }

  if (res.status !== 200) {
    check(`${route} -> ${res.status}`, false, body.slice(0, 160).replace(/\s+/g, " "));
    broken.push(route);
    continue;
  }

  // A 200 that rendered the error boundary is a failure wearing a success code.
  if (body.includes("Something went wrong")) {
    const msg = /max-w-md text-sm text-ash">([^<]{0,180})/.exec(body)?.[1] ?? "(no message rendered)";
    check(`${route} -> 200 but rendered the error boundary`, false, msg);
    broken.push(route);
    continue;
  }

  check(`${route} -> 200`, true);
}

/* ── cleanup ────────────────────────────────────────────────────────────── */

console.log(`\n${pass} passed, ${fail} failed`);
if (broken.length) console.log(`broken: ${broken.join(", ")}`);
console.log(`cleanup-org=${ORG}`);
process.exit(fail ? 1 : 0);
