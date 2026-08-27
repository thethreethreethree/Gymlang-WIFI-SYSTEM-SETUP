"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requestPasswordReset, RESET_SENT } from "@/lib/auth";

/**
 * Ask for a reset link.
 *
 * Always redirects to the SAME message whether or not the address has an
 * account. Telling the truth here would hand anyone a way to test which emails
 * belong to a gym's members, and the legitimate user loses nothing — they check
 * their inbox either way.
 *
 * This is the mirror image of the signup decision: there, the generic message
 * was a dead end and had to go; here it is the whole point. The difference is
 * whether the person can act on what they are told.
 */
export async function requestReset(formData: FormData) {
  const h = await headers();
  const clientKey =
    h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "no-forwarded-address";

  // The link has to be absolute and correct, or it points at localhost in the
  // recipient's inbox (kit 05 §8 — the base-URL variable exists for this).
  const appUrl =
    process.env.NEXT_PUBLIC_APP_URL ??
    `https://${h.get("host") ?? "luduzo.snapaweb.com"}`;

  await requestPasswordReset(String(formData.get("email") ?? ""), clientKey, appUrl);

  redirect(`/login?message=${encodeURIComponent(RESET_SENT)}`);
}
