/**
 * Route protection at the edge — a REDIRECT, not a security boundary.
 *
 * This used `@supabase/ssr` to refresh a GoTrue session on every request. That
 * is gone. Our sessions are opaque tokens resolved against PostgreSQL, and this
 * code runs in the EDGE runtime where `pg` cannot go — so it deliberately does
 * NOT validate the session here.
 *
 * WHAT IT DOES: bounces a request with no session cookie away from a protected
 * prefix, so a signed-out visitor gets the login page instead of a flash of
 * empty dashboard.
 *
 * WHAT IT DOES NOT DO, AND MUST NOT BE RELIED ON FOR: authorisation. A forged or
 * expired cookie sails straight past this check. That is fine, and it is by
 * design, because the real boundaries are both downstream and unbypassable:
 *
 *   1. every page and action resolves the session for real (`userIdFromToken`),
 *      and `requireUser` throws when it cannot — 02-BACKEND-BLUEPRINT §7,
 *      "re-check authorisation inside every action";
 *   2. underneath that, 132 RLS policies mean an unidentified caller is `anon`,
 *      and `anon` sees nothing. Verified: 23/23 probes on the box.
 *
 * Treating middleware as the gate is how apps end up with one check that, when
 * it is wrong, is wrong everywhere. Here it is a convenience, and losing it
 * costs a redirect, not a leak.
 */
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth-shared";

/** Path prefixes that require a session. */
const PROTECTED_PREFIXES = ["/dashboard", "/portal"];

/**
 * Public exceptions under a protected prefix: the PWA manifest and the generated
 * app icon. The OS fetches these during install WITHOUT the session cookie, and
 * they emit only the gym's public branding from query params — nothing private.
 *
 * Matched EXACTLY, not by prefix, so a future /portal/icon-something route is
 * not exposed by accident.
 */
const PUBLIC_EXCEPTIONS = ["/portal/manifest", "/portal/icon"];

export async function updateSession(request: NextRequest) {
  const path = request.nextUrl.pathname;

  const needsAuth =
    PROTECTED_PREFIXES.some((p) => path.startsWith(p)) && !PUBLIC_EXCEPTIONS.includes(path);

  if (needsAuth && !request.cookies.get(SESSION_COOKIE)?.value) {
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = "/login";
    redirectUrl.searchParams.set("message", "Please sign in to continue.");
    return NextResponse.redirect(redirectUrl);
  }

  return NextResponse.next({ request });
}
