"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { allow } from "@/lib/auth";
import { withAnon } from "@/lib/db";

/**
 * Claim a day pass from a scanned poster.
 *
 * UNAUTHENTICATED BY DESIGN — the whole point is that a stranger who has never
 * heard of LUDUZO can scan a code on a door and get in. That makes it a public
 * write, and 02-BACKEND-BLUEPRINT §6 is unambiguous about those: rate limit it,
 * from a table, keyed on the forwarded client address.
 *
 * The limit is per-address rather than per-poster on purpose. Limiting the
 * poster would let one bored person lock out every walk-in for the rest of the
 * day; limiting the address stops that person while the next genuine visitor
 * still gets in.
 */
export async function claimDayPass(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim();

  const h = await headers();
  const clientKey =
    h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "no-forwarded-address";

  if (!name || name.length < 2) {
    redirect(`/pass/${token}?error=${encodeURIComponent("Please enter your name.")}`);
  }

  // Generous enough for a family arriving together on one wifi, tight enough
  // that nobody scripts a thousand passes off a photograph of the poster.
  if (!(await allow("day_pass", clientKey, 6, "1 hour"))) {
    redirect(
      `/pass/${token}?error=${encodeURIComponent(
        "That is a lot of passes from one place. Please ask at the front desk.",
      )}`,
    );
  }

  const row = await withAnon(async (db) =>
    db.one<{ pass_code: string; gym_name: string; expires_at: string }>(
      "select pass_code, gym_name, expires_at from claim_day_pass($1,$2,$3)",
      [token, name, email || null],
    ),
  );

  // No row means the token is unknown or was rotated. The visitor is told one
  // thing either way — they cannot act on the difference, and the difference is
  // not theirs to learn.
  if (!row?.pass_code) {
    redirect(
      `/pass/${token}?error=${encodeURIComponent(
        "This code is no longer active. Please ask at the front desk.",
      )}`,
    );
  }

  redirect(`/pass/${token}?code=${encodeURIComponent(row.pass_code)}`);
}
