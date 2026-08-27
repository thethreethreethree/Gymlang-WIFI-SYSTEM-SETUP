/**
 * Mints the short-lived JWTs PostgREST reads, and builds a PostgREST client.
 *
 * This is the join between our own sessions and the database's identity. The
 * token's `sub` becomes `auth.uid()` inside PostgreSQL — the same value
 * `withUser` sets via `app.user_id`, arriving through the other of the two doors
 * in db/0000_bootstrap.sql. Every one of the 132 RLS policies then behaves
 * exactly as it did under Supabase, because it is asking the same question.
 *
 * The JWT is NOT a session. Sessions are opaque tokens in auth.sessions; this is
 * a 60-second bearer minted per request from an already-resolved session, and it
 * never leaves the server. Short life matters: it is the only credential that,
 * if it leaked, would let someone act as that user against PostgREST directly.
 */
import { createHmac } from "node:crypto";
import { PostgrestClient } from "@supabase/postgrest-js";

const b64url = (input: object | string) =>
  Buffer.from(typeof input === "string" ? input : JSON.stringify(input)).toString("base64url");

function secret(): string {
  const s = process.env.POSTGREST_JWT_SECRET;
  // Fail closed. Signing with an empty secret would produce a token PostgREST
  // rejects, which surfaces as "everything returns nothing" — a silent outage
  // that reads like an RLS problem. Say what is actually wrong.
  if (!s) throw new Error("POSTGREST_JWT_SECRET is not set");
  return s;
}

/** HS256, hand-rolled — a JWT is three base64url segments and one HMAC. */
export function mintToken(userId: string | null, ttlSeconds = 60): string {
  const header = b64url({ alg: "HS256", typ: "JWT" });
  const payload = b64url({
    // No user → the `anon` role, which under RLS sees nothing. That is the
    // correct representation of "not signed in", not an absent token.
    role: userId ? "authenticated" : "anon",
    ...(userId ? { sub: userId } : {}),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  });
  const signature = createHmac("sha256", secret())
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${signature}`;
}

function baseUrl(): string {
  const u = process.env.POSTGREST_URL;
  if (!u) throw new Error("POSTGREST_URL is not set");
  return u.replace(/\/$/, "");
}

/**
 * A PostgREST client bound to one identity.
 *
 * `@supabase/postgrest-js` is the very library `supabase-js` wraps for its
 * `.from()` / `.rpc()` builder — the same code that produced the request format
 * this codebase already speaks, including the 69 nested embeds and their FK
 * hints. Using it directly is what makes D5 real: 338 call sites unchanged.
 */
export function postgrestFor(userId: string | null) {
  return new PostgrestClient(baseUrl(), {
    headers: { Authorization: `Bearer ${mintToken(userId)}` },
  });
}
