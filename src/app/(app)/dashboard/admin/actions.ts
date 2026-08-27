"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { randomBytes } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { checkWebhookUrl } from "@/lib/webhooks";

export async function updateOrgSettings(formData: FormData) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const id = String(formData.get("organization_id") ?? "");
  const plan_tier = String(formData.get("plan_tier") ?? "free");
  const default_currency = String(formData.get("default_currency") ?? "USD").trim().toUpperCase() || "USD";
  const locale = String(formData.get("locale") ?? "en").trim() || "en";
  const contact_phone = String(formData.get("contact_phone") ?? "").trim();
  const address = String(formData.get("address") ?? "").trim();
  const hours = String(formData.get("hours") ?? "").trim();
  const amenities = String(formData.get("amenities") ?? "").trim();
  const cancellation_policy = String(formData.get("cancellation_policy") ?? "").trim();
  if (!id) redirect("/dashboard/admin");
  // Merge member-facing gym info into the settings jsonb without clobbering other
  // keys (branding etc.). Members read these via org_select_member (0041).
  // Branding (logo/colours/icon) is NOT written here — it lives in the Settings page,
  // which writes the settings jsonb the member app reads. The old top-level
  // brand_color/accent_color/logo_url columns this action used to write were never read
  // by the member app (M1), so they've been dropped from this form.
  const { data: cur } = await supabase.from("organizations").select("settings").eq("id", id).maybeSingle();
  const settings = {
    ...(((cur as { settings: Record<string, unknown> } | null)?.settings) ?? {}),
    phone: contact_phone || undefined,
    address: address || undefined,
    hours: hours || undefined,
    amenities: amenities || undefined,
    cancellation_policy: cancellation_policy || undefined,
  };
  const { error } = await supabase
    .from("organizations")
    .update({ plan_tier, default_currency, locale, settings })
    .eq("id", id);
  if (error) redirect("/dashboard/admin?error=" + encodeURIComponent(error.message));
  revalidatePath("/dashboard/admin");
  redirect("/dashboard/admin?ok=" + encodeURIComponent("Settings saved."));
}

export async function generateApiKey(formData: FormData) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const organization_id = String(formData.get("organization_id") ?? "");
  const name = String(formData.get("name") ?? "").trim() || "API key";
  if (!organization_id) redirect("/dashboard/admin");
  const token = "lz_" + crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
  const key_prefix = token.slice(0, 10);
  const { error } = await supabase.from("api_keys").insert({ organization_id, name, key_prefix, token });
  if (error) redirect("/dashboard/admin?error=" + encodeURIComponent(error.message));
  revalidatePath("/dashboard/admin");
  // Surface the full token once (the only time it's shown).
  redirect("/dashboard/admin?ok=" + encodeURIComponent("API key created: " + token));
}

export async function revokeApiKey(formData: FormData) {
  const supabase = await createClient();
  const id = String(formData.get("id") ?? "");
  if (!id) redirect("/dashboard/admin");
  const { error } = await supabase.from("api_keys").update({ revoked: true }).eq("id", id);
  if (error) redirect("/dashboard/admin?error=" + encodeURIComponent(error.message));
  revalidatePath("/dashboard/admin");
  redirect("/dashboard/admin");
}

export async function addWebhook(formData: FormData) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const organization_id = String(formData.get("organization_id") ?? "");
  const url = String(formData.get("url") ?? "").trim();
  const events = String(formData.get("event_types") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!organization_id || !url) redirect("/dashboard/admin?error=" + encodeURIComponent("Webhook URL is required."));

  // The address is checked HERE, at the moment it is typed, and again by the
  // runner before every send. This copy exists so the owner is told no in
  // words instead of watching deliveries fail silently; the runner's copy
  // exists because a name that is safe today can resolve elsewhere tomorrow.
  // Neither one is redundant. See src/lib/webhooks.ts for what this refuses
  // and why — in short, without it a webhook pointed at 127.0.0.1 would make
  // this server fetch its own PostgREST on the sender's behalf.
  const verdict = checkWebhookUrl(url);
  if (!verdict.ok) redirect("/dashboard/admin?error=" + encodeURIComponent(verdict.error ?? "That address cannot receive webhooks."));

  // Every delivery is signed so the receiver can prove it came from us. A
  // webhook without a secret is signed with nothing, which any stranger can
  // reproduce — so the secret is generated here rather than left null, and
  // shown to the owner once on the next screen.
  const secret = "whsec_" + randomBytes(24).toString("base64url");

  const { error } = await supabase.from("webhooks").insert({ organization_id, url, event_types: events, secret });
  if (error) redirect("/dashboard/admin?error=" + encodeURIComponent(error.message));
  revalidatePath("/dashboard/admin");
  redirect("/dashboard/admin?secret=" + encodeURIComponent(secret));
}

export async function deleteWebhook(formData: FormData) {
  const supabase = await createClient();
  const id = String(formData.get("id") ?? "");
  if (!id) redirect("/dashboard/admin");
  const { error } = await supabase.from("webhooks").delete().eq("id", id);
  if (error) redirect("/dashboard/admin?error=" + encodeURIComponent(error.message));
  revalidatePath("/dashboard/admin");
  redirect("/dashboard/admin");
}
