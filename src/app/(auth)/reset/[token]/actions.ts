"use server";

import { redirect } from "next/navigation";
import { completePasswordReset } from "@/lib/auth";

/**
 * Set the new password.
 *
 * On success the user is sent to /login rather than being signed in
 * automatically: migration 0064 destroys every session for that account as part
 * of consuming the link, so signing them straight back in would quietly
 * re-establish exactly what the reset just revoked. Typing the new password once
 * more is the confirmation that it worked.
 */
export async function submitReset(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");

  if (password !== confirm) {
    redirect(`/reset/${token}?error=${encodeURIComponent("Those two passwords don't match.")}`);
  }

  const result = await completePasswordReset(token, password);
  if (!result.ok) {
    redirect(`/reset/${token}?error=${encodeURIComponent(result.error ?? "That link is not valid.")}`);
  }

  redirect(
    `/login?message=${encodeURIComponent("Password updated. Sign in with your new password.")}`,
  );
}
