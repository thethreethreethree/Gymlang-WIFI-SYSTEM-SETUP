import type { MetadataRoute } from "next";

/**
 * Public routes only.
 *
 * 07-HANDOVER-GATE §D: a sitemap excludes private and per-customer routes. Every
 * signed-in surface is omitted, and so is /reset — its URLs carry a live
 * credential and are per-user by definition.
 *
 * This is deliberately short because the public surface IS short: LUDUZO is an
 * application, not a marketing site. Listing routes that redirect to /login
 * would pad the file and tell a crawler nothing true.
 */
const SITE_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://luduzo.178.104.130.122.nip.io";

export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  return [
    { url: SITE_URL, lastModified: now, changeFrequency: "monthly", priority: 1 },
    { url: `${SITE_URL}/login`, lastModified: now, changeFrequency: "yearly", priority: 0.5 },
    { url: `${SITE_URL}/forgot`, lastModified: now, changeFrequency: "yearly", priority: 0.1 },
  ];
}
