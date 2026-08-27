/**
 * Browser data client — REMOVED, deliberately, and kept as this note.
 *
 * This built a Supabase browser client. Its only caller was OAuthButtons, which
 * is now inert (social sign-in needs a third-party identity provider, which is
 * what this migration removes). Nothing imports this file — verified by grep on
 * 2026-08-27, not assumed.
 *
 * There is no browser data client by design. Every read and write goes through a
 * Server Component or a Server Action, because the PostgREST JWT is minted
 * server-side from a session and must never reach the browser: a token the
 * browser holds is a token that can query the database directly, outside every
 * check in this application.
 *
 * If a client-side read is ever genuinely needed, the answer is a route handler
 * that does the query server-side — not a token in the page.
 */
export function createClient(): never {
  throw new Error(
    "There is no browser data client. Use a Server Component or Server Action; " +
      "see the note in src/lib/supabase/client.ts.",
  );
}
