/**
 * Every .rpc() the application calls must actually resolve in PostgREST.
 *
 * WHY THIS EXISTS — a bug that was live for days and invisible to everything.
 *
 * PostgREST reads the database schema ONCE, at startup, and caches it. It does
 * not notice DDL. So a migration that adds a function leaves the application
 * calling something PostgREST insists does not exist:
 *
 *     Could not find the function public.gym_qr_ensure(...) in the schema cache
 *
 * `gym_qr_ensure` was added by migration 0067. The day-pass button on
 * /dashboard/qr-codes had been broken since the hour it shipped. Nothing caught
 * it: the SQL suite passed because it calls the function directly through
 * `withUser`, never through PostgREST; the page rendered 200 because the failure
 * only happens on submit; and the crash sweep passed because a 303-with-error is
 * not a crash. Three green suites, one broken button.
 *
 * The deploy hook now sends `notify pgrst, 'reload schema'` after migrating.
 * This suite is the check that the fix stays fixed — and, more importantly, that
 * the NEXT function someone adds is reachable too.
 *
 * HOW IT CHECKS. Each function is POSTed to PostgREST with the exact argument
 * NAMES the application uses, all null. PostgREST resolves overloads by argument
 * name, so nulls are enough to prove resolution. What matters is only whether
 * the answer is PGRST202 — "no function matches" — or anything else. A type
 * error, a permission error, even the function's own refusal all prove it was
 * found, which is the entire question.
 *
 * The call sites are read from the source at run time rather than listed here,
 * so a new .rpc() is covered the day it is written.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PGRST = process.env.POSTGREST_URL || "http://127.0.0.1:3114";
let pass = 0, fail = 0;
const check = (n, ok, d = "") => {
  if (ok) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n}${d ? " — " + d : ""}`); }
};

/* ── find every .rpc() in the source ────────────────────────────────────── */

const here = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.join(here, "..", "src");
const files = [];
async function walk(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walk(full);
    else if (/\.(ts|tsx)$/.test(e.name)) files.push(full);
  }
}
await walk(srcRoot);

/**
 * Argument names from an object literal, in BOTH forms JavaScript allows:
 *   { p_org: orgId, p_kind: "day_pass" }   explicit
 *   { p_org, p_email, p_role }             shorthand
 *
 * The first version of this only understood the explicit form, so it reported
 * add_staff_member as unreachable when the function was perfectly fine — the
 * call site just used shorthand. A checker that cries wolf gets ignored, which
 * is worse than not having it.
 */
function argNames(objText) {
  if (!objText) return [];
  return objText
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => (part.includes(":") ? part.slice(0, part.indexOf(":")) : part).trim())
    .filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k));
}

/** name -> Set of argument names, merged across every call site. */
const calls = new Map();
for (const f of files) {
  const src = await readFile(f, "utf8");
  for (const m of src.matchAll(/\.rpc\(\s*"([^"]+)"\s*(?:,\s*\{([^}]*)\})?/g)) {
    const name = m[1];
    const args = argNames(m[2]);
    if (!calls.has(name)) calls.set(name, new Set());
    for (const a of args) calls.get(name).add(a);
  }
}

check(`found ${calls.size} distinct rpc call(s) in the source`, calls.size > 0, String(calls.size));

/* ── ask PostgREST about each one ───────────────────────────────────────── */

const missing = [];
for (const [name, args] of [...calls].sort()) {
  const body = Object.fromEntries([...args].map((a) => [a, null]));
  let payload = "";
  let status = 0;
  try {
    const res = await fetch(`${PGRST}/rpc/${name}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    status = res.status;
    payload = await res.text();
  } catch (err) {
    missing.push(`${name} (unreachable: ${err instanceof Error ? err.message : err})`);
    continue;
  }

  // PGRST202 is the one answer that means "no function matches". Everything
  // else — a permission error, a type error, the function's own refusal —
  // proves PostgREST found it, which is all this suite asks.
  const notFound = /PGRST202/.test(payload) || /Could not find the function/i.test(payload);
  if (notFound) missing.push(`${name}(${[...args].join(", ")}) -> ${status}`);
}

check("every rpc the app calls is resolvable by PostgREST", missing.length === 0, missing.join("; "));

/* ── and that the deploy hook is what keeps it that way ─────────────────── */

const hook = await readFile(path.join(here, "..", "deploy", "post-receive"), "utf8").catch(() => "");
check("the deploy hook reloads the schema cache after migrating",
      /notify pgrst/i.test(hook),
      "post-receive does not reload PostgREST — the next new function will 404 in production");

const migrateAt = hook.indexOf("db:migrate");
const reloadAt = hook.search(/notify pgrst/i);
check("...and it does so AFTER the migrations, not before",
      migrateAt !== -1 && reloadAt > migrateAt,
      `db:migrate at ${migrateAt}, reload at ${reloadAt}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
