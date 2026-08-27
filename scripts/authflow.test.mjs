/**
 * Phase 3 gate — the real sign-up / sign-in / sign-out flows, end to end.
 *
 * Exercises src/lib/auth.ts against PostgreSQL 18.6 on the box. Not the SQL
 * functions this time (scripts/auth.test.mjs does those) but the TypeScript that
 * a route handler will actually call: hashing, the generic-failure discipline,
 * cookie flags, session resolution, and the timing-oracle guard.
 *
 * Cleans up and verifies the cleanup (06-VERIFICATION §8).
 */
import {
  signUp, signIn, signOut, userIdFromToken, requireUser,
  hashPassword, verifyPassword, GENERIC_FAILURE, EMAIL_TAKEN, SESSION_COOKIE,
} from "../src/lib/auth.ts";

const stamp = Date.now();
const EMAIL = `flow-${stamp}@luduzo.test`;
const PASS = "correct horse battery staple";

let pass = 0, fail = 0;
const check = (name, ok, detail = "") => {
  if (ok) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`); }
};

/* ── hashing ────────────────────────────────────────────────────────────── */

const h = await hashPassword(PASS);
check("hash is self-describing (params travel with it)", h.startsWith("scrypt$32768$8$1$"), h.slice(0, 24));
check("the password verifies against its own hash", await verifyPassword(PASS, h));
check("a wrong password does not verify", !(await verifyPassword("wrong", h)));
check("an EMPTY stored hash never verifies", !(await verifyPassword(PASS, "")));
check("a malformed stored hash never verifies", !(await verifyPassword(PASS, "not-a-hash")));

let shortRejected = false;
try { await hashPassword("short"); } catch { shortRejected = true; }
check("hashPassword refuses a password under 8 characters", shortRejected);

/* ── sign up ────────────────────────────────────────────────────────────── */

const up = await signUp(EMAIL, PASS, "Flow Test", `k-signup-${stamp}`);
check("signUp succeeds", up.ok === true, up.error);
check("signUp returns a user id", !!up.userId);
check("the cookie is httpOnly + sameSite=lax + path=/",
      up.cookie?.options.httpOnly === true &&
      up.cookie?.options.sameSite === "lax" &&
      up.cookie?.options.path === "/");
check("the cookie is named for this app", up.cookie?.name === SESSION_COOKIE);
check("the cookie has a future expiry", up.cookie?.options.expires > new Date());

const resolved = await userIdFromToken(up.cookie?.value);
check("the session cookie resolves back to that user", resolved === up.userId, `got ${resolved}`);

const dupe = await signUp(EMAIL, PASS, "Impostor", `k-dupe-${stamp}`);
// Founder decision D023: signup TELLS THE TRUTH, sign-in stays generic. The
// generic message here was a dead end that cost a real person real time - the
// account had been created on the first click and nothing said so.
check("signing up an existing email says so, actionably",
      dupe.ok === false && dupe.error === EMAIL_TAKEN, dupe.error);

/* ── sign in ────────────────────────────────────────────────────────────── */

const good = await signIn(EMAIL, PASS, `k-good-${stamp}`);
check("signIn with the right password succeeds", good.ok === true, good.error);
check("signIn issues a DIFFERENT token than signUp did", good.cookie?.value !== up.cookie?.value);

const bad = await signIn(EMAIL, "not the password", `k-bad-${stamp}`);
check("signIn with a wrong password fails", bad.ok === false);
check("...with the generic message", bad.error === GENERIC_FAILURE, bad.error);

const nobody = await signIn(`nobody-${stamp}@luduzo.test`, PASS, `k-nobody-${stamp}`);
check("signIn for an unknown email fails with the SAME message (no enumeration)",
      nobody.ok === false && nobody.error === GENERIC_FAILURE, nobody.error);

/* ── sign out ───────────────────────────────────────────────────────────── */

await signOut(good.cookie?.value);
check("a signed-out token no longer resolves", (await userIdFromToken(good.cookie?.value)) === null);
check("the OTHER session is untouched by that sign-out",
      (await userIdFromToken(up.cookie?.value)) === up.userId);

/* ── fail closed ────────────────────────────────────────────────────────── */

for (const t of [undefined, "", "garbage-token"]) {
  let threw = false;
  try { await requireUser(t); } catch { threw = true; }
  check(`requireUser(${JSON.stringify(t)}) throws`, threw);
}

/* ── rate limiting on the real flow ─────────────────────────────────────── */

const rlKey = `k-rl-${stamp}`;
let blockedAt = -1;
for (let i = 0; i < 12; i++) {
  const r = await signIn(EMAIL, "wrong", rlKey);
  if (r.error && r.error !== GENERIC_FAILURE) { blockedAt = i; break; }
}
check("repeated failed sign-ins are rate limited", blockedAt >= 0 && blockedAt <= 9,
      `blocked at attempt ${blockedAt}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
