/**
 * The ONLY way this application reaches the database.
 *
 * ─── WHY THIS FILE IS SHAPED LIKE A DOOR AND NOT A CLIENT ────────────────────
 *
 * LUDUZO's tenant isolation lives in PostgreSQL: 132 RLS policies across 45
 * tables, every one of them asking `auth.uid()`. Under Supabase that identity
 * arrived automatically with the request. Here it does not — WE set it, per
 * transaction, and a query that runs without it is not an error. It is a
 * cross-tenant data leak that returns a 200.
 *
 * So there is no exported pool, no exported client, and no `query()` helper.
 * There are exactly two doors, and both of them establish identity before any
 * statement runs:
 *
 *   withUser(userId, fn)  acts as `authenticated`, as that user
 *   withAnon(fn)          acts as `anon` — pre-session paths only, and it can
 *                         only reach the six definer functions in 0062
 *
 * Verified on the box 2026-08-27: all 23 RLS probes pass against this model on
 * PostgreSQL 18.6 as a non-superuser role.
 *
 * Governed by 02-BACKEND-BLUEPRINT §1 (cache the connection; never bundle the
 * native driver — `pg` is in serverExternalPackages) and §7 (fail closed).
 */
import { Pool, type PoolClient } from "pg";

/**
 * §1: "Cache the connection across hot reloads. A dev server that opens a new
 * handle per reload exhausts them. Cache on globalThis."
 */
const globalForDb = globalThis as unknown as { __luduzoPool?: Pool };

function pool(): Pool {
  if (!globalForDb.__luduzoPool) {
    const connectionString = process.env.LUDUZO_APP_DATABASE_URL;
    if (!connectionString) {
      // Fail closed and say nothing about what is or is not configured beyond
      // what an operator needs. There is no "fall back to the owner role" path:
      // that would silently run the whole app with RLS bypassed.
      throw new Error("LUDUZO_APP_DATABASE_URL is not set");
    }
    globalForDb.__luduzoPool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
  }
  return globalForDb.__luduzoPool;
}

/** What a caller may do inside a scoped transaction. Deliberately minimal. */
export interface Scoped {
  query<R = unknown>(text: string, params?: unknown[]): Promise<R[]>;
  one<R = unknown>(text: string, params?: unknown[]): Promise<R | null>;
}

function scoped(client: PoolClient): Scoped {
  return {
    async query<R>(text: string, params?: unknown[]) {
      const r = await client.query(text, params as never);
      return r.rows as R[];
    },
    async one<R>(text: string, params?: unknown[]) {
      const r = await client.query(text, params as never);
      return (r.rows[0] as R) ?? null;
    },
  };
}

/**
 * Run `fn` as `authenticated`, as this specific user, inside one transaction.
 *
 * `set_config(..., true)` IS `SET LOCAL` — it lasts for this transaction only,
 * so a pooled connection handed to the next request carries nothing over. That
 * property is load-bearing: without it, connection reuse would leak one user's
 * identity into another user's queries.
 *
 * `auth.uid()` reads `app.user_id` (its second door — the first is PostgREST's
 * request.jwt.claims), so every policy behaves exactly as it did under Supabase.
 */
export async function withUser<T>(
  userId: string,
  fn: (db: Scoped) => Promise<T>,
): Promise<T> {
  // §7 fail closed. An empty, null or undefined id must never reach the database
  // as "no identity" — auth.uid() would return NULL and policies would evaluate
  // against nobody. Throw here, loudly, rather than return an empty result set
  // that reads like "this user has no data".
  if (!userId || typeof userId !== "string") {
    throw new Error("withUser requires a user id — refusing to query without an identity");
  }

  const client = await pool().connect();
  try {
    await client.query("begin");
    // Role name is a constant, never interpolated from input.
    await client.query("set local role authenticated");
    // The id IS parameterised — set_config takes it as a value, so there is no
    // string-building anywhere near it.
    await client.query("select set_config('app.user_id', $1, true)", [userId]);
    const out = await fn(scoped(client));
    await client.query("commit");
    return out;
  } catch (err) {
    try {
      await client.query("rollback");
    } catch {
      /* the connection is already broken; the pool will discard it */
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Run `fn` as `anon` — the pre-session door.
 *
 * WHAT HAPPENED TO withServiceRole. It was here, and it was a lie. Measured on
 * the box 2026-08-27: it ran as `luduzo_app` with `bypassrls=0` and no identity,
 * and could not even read the auth schema — because `luduzo_app` is NOINHERIT,
 * so it holds none of its memberships' rights until it explicitly switches. It
 * elevated nothing. Founder decision the same day: delete it, and do privileged
 * work through SECURITY DEFINER functions instead, which is how the other 68
 * privileged operations in this schema already work.
 *
 * So `anon` here is genuinely unprivileged. It holds no table rights on the auth
 * schema at all — `db/0000b_grants.sql` revokes them. What it CAN do is EXECUTE
 * the six named functions in migration 0062: look a user up for login, register,
 * create/resolve/destroy a session, and check a rate limit. That list IS the
 * pre-session API surface, and adding to it takes a migration rather than a line
 * of TypeScript — which is the point.
 */
export async function withAnon<T>(fn: (db: Scoped) => Promise<T>): Promise<T> {
  const client = await pool().connect();
  try {
    await client.query("begin");
    await client.query("set local role anon");
    const out = await fn(scoped(client));
    await client.query("commit");
    return out;
  } catch (err) {
    try {
      await client.query("rollback");
    } catch {
      /* the connection is already broken; the pool will discard it */
    }
    throw err;
  } finally {
    client.release();
  }
}
