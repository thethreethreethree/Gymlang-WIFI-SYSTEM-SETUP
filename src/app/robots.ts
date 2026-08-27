import type { MetadataRoute } from "next";

/**
 * Crawler policy.
 *
 * Everything behind a session is disallowed. Those routes already redirect when
 * signed out, so this is discovery hygiene rather than a security control — but
 * a gym's member portal appearing in search results, even as a redirect, is not
 * something an owner would expect or want.
 *
 * /reset is excluded for a stronger reason: a reset URL contains a live
 * credential. It must never be crawled, logged by a crawler, or retained.
 */
const SITE_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://luduzo.178.104.130.122.nip.io";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/dashboard", "/portal", "/onboarding", "/reset", "/auth", "/pass"],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
