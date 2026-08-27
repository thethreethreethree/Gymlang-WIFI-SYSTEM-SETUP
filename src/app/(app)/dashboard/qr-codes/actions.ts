"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

/**
 * Create the gym's day-pass code, or replace it.
 *
 * Rotating is the answer to a poster that walked off, got photographed, or was
 * left up after a location closed. The old row is kept and marked inactive
 * rather than deleted, so a pass claimed last week can still be traced to the
 * poster it came from — `guest_passes.metadata` records the token.
 *
 * Authorisation is re-checked inside gym_qr_ensure as well as here
 * (02-BACKEND-BLUEPRINT §7: a form rendered on an authorised page is not proof
 * the submission is authorised).
 */
export async function ensureDayPassCode(formData: FormData) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const orgId = String(formData.get("organization_id") ?? "");
  const rotate = String(formData.get("rotate") ?? "") === "true";
  if (!orgId) redirect("/dashboard/qr-codes?error=" + encodeURIComponent("Pick a gym first."));

  const { error } = await supabase.rpc("gym_qr_ensure", {
    p_org: orgId,
    p_kind: "day_pass",
    p_rotate: rotate,
  });

  if (error) {
    redirect("/dashboard/qr-codes?error=" + encodeURIComponent(error.message));
  }

  revalidatePath("/dashboard/qr-codes");
  redirect(
    "/dashboard/qr-codes?ok=" +
      encodeURIComponent(
        rotate
          ? "New code created. The old poster no longer works — print and replace it."
          : "Day pass code ready.",
      ),
  );
}
