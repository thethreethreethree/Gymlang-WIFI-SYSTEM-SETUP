import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * OAuth / magic-link callback — NO LONGER FUNCTIONAL, and honest about it.
 *
 * This route exchanged a Supabase `?code` for a session cookie. Supabase is gone
 * (Hetzner migration, 2026-08-27) and with it GoTrue's code exchange. OAuth
 * itself is also out of scope now: it means delegating sign-in to Google or
 * Apple, which is the third-party dependency this migration removes.
 *
 * It is kept as a route rather than deleted so that any bookmarked or in-flight
 * callback URL lands somewhere truthful instead of a 404 that looks like an
 * outage. It never pretends to have signed anyone in.
 *
 * If social sign-in is reinstated, this is where our own provider exchange goes.
 */
export async function GET(request: NextRequest) {
  const { origin } = new URL(request.url);
  return NextResponse.redirect(
    `${origin}/login?message=${encodeURIComponent(
      "Social sign-in isn't available. Please sign in with your email and password.",
    )}`,
  );
}
