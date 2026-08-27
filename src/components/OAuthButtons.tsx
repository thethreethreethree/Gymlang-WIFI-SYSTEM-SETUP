/**
 * Social sign-in — NOT AVAILABLE, and deliberately rendering nothing.
 *
 * This component used `supabase.auth.signInWithOAuth` and depended on providers
 * configured in the Supabase dashboard. It was already inert (the comment it
 * carried said so), and after the Hetzner migration it cannot work at all:
 * Supabase is gone, and OAuth by definition means handing sign-in to Google or
 * Apple — a third-party service, which is the thing this migration exists to
 * remove.
 *
 * It renders NOTHING rather than showing a button that cannot succeed. A control
 * that looks available and is not is worse than its absence
 * (04-CONTENT-AND-MEDIA §6: a claim the product does not honour).
 *
 * The file is kept, not deleted, because reinstating social sign-in is the
 * founder's decision and not the agent's. Doing so needs an OAuth client of our
 * own against each provider — real work, and a real dependency to accept.
 *
 * `NEXT_PUBLIC_OAUTH_ENABLED` still gates the call site in login/page.tsx, so
 * nothing renders even if this is reinstated without that flag being set.
 */
export function OAuthButtons() {
  return null;
}
