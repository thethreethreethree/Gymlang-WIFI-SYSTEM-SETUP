/**
 * The server-side data client — same shape as before, different engine.
 *
 * This file used to build a Supabase client. It now builds a PostgREST client
 * pointed at 127.0.0.1 on our own box, plus an `auth` object backed by our own
 * sessions. The EXPORT AND THE SHAPE ARE DELIBERATELY UNCHANGED so that the 338
 * `.from()` call sites, the 14 `.rpc()` calls and the 131 `auth.getUser()` calls
 * across 96 files keep working exactly as written.
 *
 * That is founder decision D5: run PostgREST rather than hand-port every query.
 * `@supabase/postgrest-js` is the same library `supabase-js` wraps to build
 * those requests, so the wire format — including all 69 nested embeds and their
 * FK-hint disambiguation — is identical by construction rather than by
 * reimplementation. Verified on the box 2026-08-27: a three-level embed
 * (invoices → members → organizations) returned the same shape it did under
 * Supabase, and the same query with no token returned `[]`.
 *
 * The file KEEPS its path (`lib/supabase/server.ts`) on purpose. Renaming it
 * would touch every importer for no behavioural gain, and this is a migration,
 * not a tidy-up. The name is now a lie about the vendor and true about the role.
 */
import { cookies } from "next/headers";
import { postgrestFor } from "@/lib/postgrest";
import { SESSION_COOKIE, identityFromToken } from "@/lib/auth";

/** Matches the fields the app actually reads off a Supabase user object. */
export interface AppUser {
  id: string;
  email?: string;
}

/**
 * Next 15/16: `cookies()` is async, so this factory stays async — every call
 * site already awaits it.
 */
export async function createClient() {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;

  // One session resolution per request. Returns null for an absent, unknown or
  // expired token, and null becomes an `anon` JWT — which under RLS sees
  // nothing. Failing closed is the default, not a branch.
  //
  // Resolves the EMAIL too. Returning only the id was a regression: three call
  // sites read user.email, and the worst of them writes `account_email` into the
  // member's own data export, where a blank field is silent.
  const identity = await identityFromToken(token);
  const userId = identity?.id ?? null;
  const rest = postgrestFor(userId);

  return {
    from: rest.from.bind(rest),
    rpc: rest.rpc.bind(rest),
    schema: rest.schema.bind(rest),

    auth: {
      /**
       * Same return shape as `supabase.auth.getUser()`, because 131 call sites
       * destructure `{ data: { user } }` and check `if (!user)`. Returning the
       * same shape is what lets those 131 sites stay untouched.
       */
      async getUser(): Promise<{ data: { user: AppUser | null }; error: null }> {
        if (!identity) return { data: { user: null }, error: null };
        return { data: { user: { id: identity.id, email: identity.email } }, error: null };
      },
    },
  };
}

export type AppClient = Awaited<ReturnType<typeof createClient>>;
