"use server";

import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { signIn, signUp, GENERIC_FAILURE, SESSION_COOKIE } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

/**
 * Sign-in and sign-up, on our own auth rather than GoTrue.
 *
 * The shape of these actions is unchanged — same names, same FormData contract,
 * same redirects — so the login page did not have to be touched. What changed is
 * underneath: password verification, sessions and rate limiting now live in
 * migration 0062 and src/lib/auth.ts.
 */

/**
 * The rate-limit key must come from the FORWARDED client address
 * (02-BACKEND-BLUEPRINT §6). nginx sets X-Real-IP; if that header is missing,
 * every visitor shares one bucket and a single attacker locks out the whole
 * site — the exact failure the founder's own queue records as C11 against
 * website-dev-sales. Falling back to a constant is therefore FAIL-CLOSED-ish by
 * design: it throttles everyone rather than nobody, and it is visible.
 */
async function clientKey(): Promise<string> {
  const h = await headers();
  return (
    h.get("x-real-ip") ??
    h.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "no-forwarded-address"
  );
}

export async function login(formData: FormData) {
  const result = await signIn(
    String(formData.get("email") ?? ""),
    String(formData.get("password") ?? ""),
    await clientKey(),
  );

  if (!result.ok || !result.cookie) {
    redirect(`/login?error=${encodeURIComponent(result.error ?? GENERIC_FAILURE)}`);
  }

  const store = await cookies();
  store.set(result.cookie.name, result.cookie.value, result.cookie.options);

  // Route staff to the dashboard; members to the portal. This read happens with
  // the session already set, so RLS answers as that user.
  const supabase = await createClient();
  const { count } = await supabase
    .from("organization_members")
    .select("id", { count: "exact", head: true });

  revalidatePath("/", "layout");
  redirect(count && count > 0 ? "/dashboard" : "/portal");
}

export async function signup(formData: FormData) {
  const result = await signUp(
    String(formData.get("email") ?? ""),
    String(formData.get("password") ?? ""),
    String(formData.get("full_name") ?? "") || null,
    await clientKey(),
  );

  if (!result.ok || !result.cookie) {
    redirect(`/login?error=${encodeURIComponent(result.error ?? GENERIC_FAILURE)}`);
  }

  // Signed in immediately. There is no email-confirmation step yet — the mail
  // relay is wired but confirmation is not built — so the old copy promising a
  // confirmation email would have been a claim the product does not honour
  // (04-CONTENT-AND-MEDIA §6: never ship a claim nothing makes true).
  const store = await cookies();
  store.set(result.cookie.name, result.cookie.value, result.cookie.options);

  revalidatePath("/", "layout");
  redirect("/portal");
}

/** Shared by both sign-out actions so the cookie is cleared in exactly one way. */
export async function clearSessionCookie() {
  const store = await cookies();
  store.delete(SESSION_COOKIE);
}
