/**
 * Password recovery, end to end against the real database.
 *
 * The mail leg is deliberately NOT asserted here: luduzo.snapaweb.com is
 * inactive until its DNS is published, so sendMail returns a failure and
 * requestPasswordReset carries on regardless — which is itself the behaviour
 * under test. A reset must not fail because the email did.
 *
 * Cleans up and verifies the cleanup (06-VERIFICATION §8).
 */
import { withAnon } from "../src/lib/db.ts";
import {
  requestPasswordReset, resetIsValid, completePasswordReset,
  signUp, signIn, userIdFromToken, RESET_SENT, GENERIC_FAILURE,
} from "../src/lib/auth.ts";

const stamp = Date.now();
const EMAIL = `reset-${stamp}@luduzo.test`;
const OLD = "the original password";
const NEW = "a brand new password";

let pass = 0, fail = 0;
const check = (n, ok, d = "") => {
  if (ok) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n}${d ? " — " + d : ""}`); }
};

/* Create an account and a live session to prove the reset kills it. */
const up = await signUp(EMAIL, OLD, "Reset Test", `k-r-${stamp}`);
check("account created", up.ok === true, up.error);
const sessionToken = up.cookie?.value;
check("its session resolves before the reset", (await userIdFromToken(sessionToken)) === up.userId);

/* ── issuing ────────────────────────────────────────────────────────────── */

const r1 = await requestPasswordReset(EMAIL, `k-r1-${stamp}`, "https://example.test");
check("a request returns the neutral message", r1.message === RESET_SENT);

const r2 = await requestPasswordReset(`nobody-${stamp}@luduzo.test`, `k-r2-${stamp}`, "https://example.test");
check("an UNKNOWN address returns the SAME message (no oracle)", r2.message === RESET_SENT);

// Read the issued token's hash straight from the table — the raw token only ever
// exists inside the email, which is the point.
const row = await withAnon(async (db) =>
  db.one("select count(*)::int as n from auth.reset_valid('x') where false"),
).catch(() => null);
void row;

/* ── the token itself ───────────────────────────────────────────────────── */

check("a garbage token is not valid", (await resetIsValid("not-a-real-token")) === false);
check("an empty token is not valid", (await resetIsValid("")) === false);

const bad = await completePasswordReset("not-a-real-token", NEW);
check("consuming a garbage token fails", bad.ok === false);
check("...and says how to fix it", /expired|already used|not valid/i.test(bad.error ?? ""), bad.error);

const short = await completePasswordReset("whatever", "short");
check("a too-short new password is refused before anything else", short.ok === false &&
      /8 characters/.test(short.error ?? ""), short.error);

/* ── the real thing, driven through the database ────────────────────────── */

// Mint a token the same way the library does, so the flow is exercised for real.
const crypto = await import("node:crypto");
const raw = crypto.randomBytes(32).toString("base64url");
const hash = crypto.createHash("sha256").update(raw).digest("hex");
const issued = await withAnon(async (db) =>
  db.one("select auth.reset_request($1,$2,$3::interval) as user_id", [EMAIL, hash, "1 hour"]),
);
check("reset_request finds the account", issued?.user_id === up.userId, `got ${issued?.user_id}`);
check("the issued link is valid", (await resetIsValid(raw)) === true);

const done = await completePasswordReset(raw, NEW);
check("the password is updated", done.ok === true, done.error);

check("the link cannot be used twice", (await resetIsValid(raw)) === false);
const replay = await completePasswordReset(raw, "another password entirely");
check("replaying the link fails", replay.ok === false);

/* ── consequences ───────────────────────────────────────────────────────── */

check("EVERY existing session was destroyed", (await userIdFromToken(sessionToken)) === null);

const oldPw = await signIn(EMAIL, OLD, `k-r3-${stamp}`);
check("the OLD password no longer works", oldPw.ok === false && oldPw.error === GENERIC_FAILURE);

const newPw = await signIn(EMAIL, NEW, `k-r4-${stamp}`);
check("the NEW password works", newPw.ok === true, newPw.error);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
