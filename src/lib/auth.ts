/**
 * LUDUZO auth — replaces the parts of Supabase GoTrue this app actually used.
 *
 * Sign up, sign in, sign out, session resolution, and the rate limiting the
 * codebase had none of. Every privileged step goes through the SECURITY DEFINER
 * functions in migration 0062 via `withAnon` — this file never touches the auth
 * tables directly, and could not if it tried (0000b revokes them from `anon`).
 *
 * ─── PASSWORD HASHING: scrypt, not argon2 ────────────────────────────────────
 * argon2 is the fashionable answer and needs a NATIVE binding. 02-BACKEND-
 * BLUEPRINT §1 warns that a bundled native module "breaks at runtime, and it
 * breaks in production rather than in dev", and 05-DEPLOYMENT-METHOD §12 warns
 * that a native module resolved on a newer-Node dev machine may have no prebuilt
 * binary for the box's Node. scrypt is in Node core: no binding, no prebuild, no
 * version skew, and it is a memory-hard KDF in its own right. The parameters
 * below are deliberately explicit so they can be raised later — and the format
 * carries them, so raising them does not invalidate existing hashes.
 *
 * Governed by 02-BACKEND-BLUEPRINT §7 (fail closed, constant-time, re-check
 * inside every action, one message for all failures) and §6 (rate limit in a
 * table, not memory).
 */
import { randomBytes, scrypt as _scrypt, timingSafeEqual, createHash } from "node:crypto";
import { promisify } from "node:util";
import { withAnon, withUser } from "@/lib/db";
import { sendMail } from "@/lib/mail";

const scrypt = promisify(_scrypt) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

// Node's scrypt caps memory at 32 MiB by default and REFUSES rather than
// degrading. N=2^15, r=8 needs exactly 128*N*r = 33,554,432 bytes — a hair over
// that cap — so every hash threw ERR_CRYPTO_INVALID_SCRYPT_PARAMS. Found by
// running it on the box's Node 22.23.1, not by reading the code: the parameters
// look entirely reasonable and the failure is in a default nobody mentions.
// Raise the ceiling rather than lower the KDF.
const MAXMEM = 96 * 1024 * 1024;

/** Tuned for ~100ms on the box's CPU. Stored per-hash so they can be raised. */
const KDF = { N: 2 ** 15, r: 8, p: 1, keylen: 64 };

/** 128 * N * r, the memory scrypt actually needs — asserted, not assumed. */
export const scryptBytes = (N: number, r: number) => 128 * N * r;

// Defined in auth-shared so the edge runtime can read it without pulling in `pg`.
export { SESSION_COOKIE } from "@/lib/auth-shared";
import { SESSION_COOKIE } from "@/lib/auth-shared";
const SESSION_TTL = "30 days";

/* ────────────────────────────────────────────────────────── password hashing */

export async function hashPassword(password: string): Promise<string> {
  if (!password || password.length < 8) {
    throw new Error("password must be at least 8 characters");
  }
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KDF.keylen, { ...KDF, maxmem: MAXMEM });
  // Self-describing: the parameters travel with the hash, so raising N later
  // does not invalidate every existing password.
  return `scrypt$${KDF.N}$${KDF.r}$${KDF.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  // An empty stored hash means "no password set — cannot sign in" (see
  // db/0000_bootstrap.sql). Reject it explicitly rather than letting the KDF
  // decide: fail closed, visibly.
  if (!stored || !password) return false;

  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;

  const [, n, r, p, saltB64, keyB64] = parts;
  const salt = Buffer.from(saltB64, "base64");
  const expected = Buffer.from(keyB64, "base64");
  const actual = await scrypt(password, salt, expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: MAXMEM,
  });
  // §7: constant-time comparison over equal-length buffers.
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

/* ──────────────────────────────────────────────────────────────── sessions */

/** The cookie carries the token; only its HASH is ever stored. */
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export interface SessionCookie {
  name: string;
  value: string;
  options: {
    httpOnly: true;
    sameSite: "lax";
    secure: boolean;
    path: "/";
    expires: Date;
  };
}

function cookieFor(token: string, expires: Date): SessionCookie {
  return {
    name: SESSION_COOKIE,
    value: token,
    options: {
      httpOnly: true,
      sameSite: "lax",
      // C13 in the founder's residuals queue: a browser will NOT send a secure
      // cookie over http://, so sign-in appears to succeed and the next request
      // is anonymous, with no error anywhere. That is why nginx + TLS go up
      // BEFORE this app is ever reachable — see deploy/nginx-luduzo.conf.
      secure: process.env.NODE_ENV === "production",
      path: "/",
      expires,
    },
  };
}

/* ───────────────────────────────────────────────────────────── rate limiting */

/**
 * §6: a table, not memory — "the process restarts on every deploy, and an
 * in-memory limiter forgets everything at exactly the moment it matters."
 *
 * The key must come from the FORWARDED client address. nginx sets X-Real-IP;
 * without it every visitor shares one bucket and one person locks out everyone.
 */
export async function allow(kind: string, key: string, limit: number, window: string) {
  const row = await withAnon(async (db) =>
    db.one<{ ok: boolean }>("select auth.rate_check($1,$2,$3,$4::interval) as ok", [
      kind,
      key || "unknown",
      limit,
      window,
    ]),
  );
  return row?.ok === true;
}

/* ─────────────────────────────────────────────────────────────────── flows */

/**
 * SIGN-IN keeps one message for every failure, because that is the surface where
 * a wrong password must be indistinguishable from an unknown account (§7).
 */
export const GENERIC_FAILURE = "Those details didn't match. Check them and try again.";

/**
 * SIGN-UP does NOT. Founder decision 2026-08-27, after the generic message cost a
 * real person real time: the account had been created on the first click, every
 * later click said "those details didn't match", and there was no way to learn
 * that the correct action was to sign in.
 *
 * 04-CONTENT-AND-MEDIA §5: an error must say "what went wrong and how to fix it".
 * The honest tradeoff, stated rather than hidden: this makes the signup form a
 * way to test whether an email is registered. That exposure is real, it is small,
 * and it is the trade nearly every product makes — because the alternative is a
 * dead end for the legitimate user, which is what actually happened.
 */
export const EMAIL_TAKEN = "That email already has an account. Sign in instead.";

export interface AuthResult {
  ok: boolean;
  error?: string;
  userId?: string;
  cookie?: SessionCookie;
}

export async function signUp(
  email: string,
  password: string,
  fullName: string | null,
  clientKey: string,
): Promise<AuthResult> {
  if (!(await allow("signup", clientKey, 5, "1 hour"))) {
    return { ok: false, error: "Too many attempts. Try again later." };
  }
  const hash = await hashPassword(password);
  const created = await withAnon(async (db) =>
    db.one<{ id: string | null }>("select auth.register($1,$2,$3) as id", [email, hash, fullName]),
  );
  if (!created?.id) {
    // register() returns NULL for a duplicate email and only for that. Confirm it
    // rather than assume, so a future failure mode cannot silently inherit this
    // message — then say something the person can act on.
    const existing = await withAnon(async (db) =>
      db.one<{ id: string }>("select id from auth.user_for_login($1)", [email]),
    );
    return { ok: false, error: existing?.id ? EMAIL_TAKEN : GENERIC_FAILURE };
  }
  return startSession(created.id);
}

export async function signIn(
  email: string,
  password: string,
  clientKey: string,
): Promise<AuthResult> {
  if (!(await allow("login", clientKey, 8, "5 minutes"))) {
    return { ok: false, error: "Too many attempts. Try again later." };
  }
  const user = await withAnon(async (db) =>
    db.one<{ id: string; encrypted_password: string }>(
      "select id, encrypted_password from auth.user_for_login($1)",
      [email],
    ),
  );
  // Hash anyway when the user does not exist, so a missing account and a wrong
  // password take the same time. Otherwise the response time is the oracle.
  const stored = user?.encrypted_password ?? "scrypt$32768$8$1$AAAA$AAAA";
  const good = await verifyPassword(password, stored);
  if (!user || !good) return { ok: false, error: GENERIC_FAILURE };
  return startSession(user.id);
}

async function startSession(userId: string): Promise<AuthResult> {
  const token = randomBytes(32).toString("base64url");
  const row = await withAnon(async (db) =>
    db.one<{ expires_at: string }>("select auth.session_create($1,$2,$3::interval) as expires_at", [
      userId,
      tokenHash(token),
      SESSION_TTL,
    ]),
  );
  return {
    ok: true,
    userId,
    cookie: cookieFor(token, new Date(row!.expires_at)),
  };
}

export async function signOut(token: string | undefined) {
  if (!token) return;
  await withAnon(async (db) => db.query("select auth.session_destroy($1)", [tokenHash(token)]));
}

/** Resolve a cookie to a user id, or null. Fail closed at every branch. */
export async function userIdFromToken(token: string | undefined): Promise<string | null> {
  if (!token) return null;
  const row = await withAnon(async (db) =>
    db.one<{ user_id: string | null }>("select auth.session_user($1) as user_id", [tokenHash(token)]),
  );
  return row?.user_id ?? null;
}

/* ─────────────────────────────────────────────────────── password recovery */

/**
 * The message shown whether or not the address has an account.
 *
 * This is the surface where the generic answer is RIGHT — unlike signup, where
 * it was a dead end. Here, saying "no account with that email" hands an attacker
 * a membership oracle for a gym's member list, and the legitimate user loses
 * nothing: they check their inbox either way.
 */
export const RESET_SENT =
  "If that email has an account, a reset link is on its way. It expires in an hour.";

/**
 * Issue a reset link and mail it. ALWAYS returns the same message.
 *
 * The token is random and only its HASH is stored, exactly like a session — the
 * table must be useless to whoever reads it. The idempotency key derives from the
 * token, so a timed-out POST that is retried cannot send a second email.
 */
export async function requestPasswordReset(
  email: string,
  clientKey: string,
  appUrl: string,
): Promise<{ message: string }> {
  // Tighter than login: a reset both writes AND sends mail, so an unlimited
  // endpoint is a way to use us to spam somebody else's inbox.
  if (!(await allow("reset", clientKey, 5, "1 hour"))) {
    return { message: RESET_SENT };
  }

  const token = randomBytes(32).toString("base64url");
  const row = await withAnon(async (db) =>
    db.one<{ user_id: string | null }>(
      "select auth.reset_request($1,$2,$3::interval) as user_id",
      [email, tokenHash(token), "1 hour"],
    ),
  );

  // No account: send nothing, say the same thing.
  if (!row?.user_id) return { message: RESET_SENT };

  const link = `${appUrl.replace(/\/$/, "")}/reset/${token}`;
  await sendMail({
    to: email,
    subject: "Reset your LUDUZO password",
    idempotencyKey: `reset-${tokenHash(token).slice(0, 32)}`,
    text: [
      "Someone asked to reset the password for this LUDUZO account.",
      "",
      "Open this link to choose a new one. It expires in one hour and can only be used once:",
      link,
      "",
      "If this wasn't you, ignore this email — nothing has changed, and the link",
      "stops working on its own.",
    ].join("\n"),
  });

  return { message: RESET_SENT };
}

/** Is this link still good? Checked before rendering the form, not after. */
export async function resetIsValid(token: string): Promise<boolean> {
  if (!token) return false;
  const row = await withAnon(async (db) =>
    db.one<{ ok: boolean }>("select auth.reset_valid($1) as ok", [tokenHash(token)]),
  );
  return row?.ok === true;
}

/**
 * Set the new password and consume the link.
 *
 * Every session for that user dies inside the same function (migration 0064). If
 * the reason for the reset was that somebody else had the password, leaving
 * their session alive would make the whole exercise theatre.
 */
export async function completePasswordReset(
  token: string,
  newPassword: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!token) return { ok: false, error: "That reset link is not valid." };
  if (!newPassword || newPassword.length < 8) {
    return { ok: false, error: "Your new password must be at least 8 characters." };
  }

  const hash = await hashPassword(newPassword);
  const row = await withAnon(async (db) =>
    db.one<{ ok: boolean }>("select auth.reset_consume($1,$2) as ok", [tokenHash(token), hash]),
  );

  if (row?.ok !== true) {
    return {
      ok: false,
      // Names the likely cause AND the way forward (04-CONTENT-AND-MEDIA §5).
      error: "That reset link has expired or was already used. Request a new one.",
    };
  }
  return { ok: true };
}

/**
 * Resolve a session to id AND email, in one round trip.
 *
 * Separate from userIdFromToken on purpose: most requests only need the id, and
 * the hot path should stay as cheap as it is. This is for the surfaces that
 * genuinely display or export the address — the dashboard greeting, the portal
 * header, and the member data export.
 */
export async function identityFromToken(
  token: string | undefined,
): Promise<{ id: string; email: string } | null> {
  if (!token) return null;
  const row = await withAnon(async (db) =>
    db.one<{ user_id: string | null; email: string | null }>(
      "select user_id, email from auth.session_identity($1)",
      [tokenHash(token)],
    ),
  );
  return row?.user_id ? { id: row.user_id, email: row.email ?? "" } : null;
}

/**
 * §7: "Re-check authorisation inside every action. A form rendered on an
 * authorised page is not proof the submission is authorised."
 *
 * Every server action and route handler that writes calls this, not the page
 * that rendered it. RLS is the backstop underneath, never the only check.
 */
export async function requireUser(token: string | undefined): Promise<string> {
  const userId = await userIdFromToken(token);
  if (!userId) throw new Error("not authenticated");
  return userId;
}

/** Convenience: run a query as the signed-in user, or throw. */
export async function asUser<T>(
  token: string | undefined,
  fn: Parameters<typeof withUser<T>>[1],
): Promise<T> {
  return withUser(await requireUser(token), fn);
}
