import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getWritableOrgs } from "@/lib/orgs";
import { PLAN_INTERVALS, MANAGEMENT_ROLES, formatMoney } from "@/lib/billing";
import { OrgPicker } from "@/components/OrgPicker";
import { createPlan, togglePlanActive } from "./actions";

export const dynamic = "force-dynamic";

type PlanRow = {
  id: string;
  name: string;
  price_cents: number;
  currency: string;
  interval: string;
  active: boolean;
  organization: { name: string } | null;
};

export default async function PlansPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data } = await supabase
    .from("plans")
    .select("id, name, price_cents, currency, interval, active, organization:organizations(name)")
    .order("price_cents", { ascending: true })
    .limit(200);
  const plans = (data ?? []) as unknown as PlanRow[];
  const orgs = await getWritableOrgs(supabase, MANAGEMENT_ROLES);

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 p-8">
      <div>
        <Link href="/dashboard" className="text-sm text-ash hover:underline">
          ← Dashboard
        </Link>
        <h1 className="mt-1 text-h1 text-bone">Membership plans</h1>
      </div>

      {error ? (
        <p className="rounded-md border border-loss/40 bg-loss/10 px-3 py-2 text-sm text-loss">
          {error}
        </p>
      ) : null}

      {plans.length === 0 ? (
        <p className="rounded-md border border-onyx bg-onyx p-6 text-center text-sm text-ash ">
          No plans yet.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-onyx rounded-md border border-onyx dark:divide-onyx dark:border-onyx">
          {plans.map((p) => (
            <li key={p.id} className="flex items-center justify-between px-4 py-3">
              <span className="flex flex-col">
                <span className="font-medium">{p.name}</span>
                <span className="text-xs text-ash">
                  {p.organization?.name ? `${p.organization.name} · ` : ""}
                  {p.active ? "active" : "inactive"}
                </span>
              </span>
              <span className="flex items-center gap-3">
                <span className="text-sm">
                  {formatMoney(p.price_cents, p.currency)}
                  <span className="text-xs text-ash"> / {p.interval}</span>
                </span>
                {orgs.length > 0 ? (
                  <form action={togglePlanActive}>
                    <input type="hidden" name="id" value={p.id} />
                    <input type="hidden" name="active" value={String(p.active)} />
                    <button className="rounded-md border border-iron px-2 py-1 text-xs font-medium hover:bg-onyx-2 hover:bg-onyx-2">
                      {p.active ? "Deactivate" : "Activate"}
                    </button>
                  </form>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}

      {orgs.length > 0 ? (
        <form action={createPlan} className="flex flex-col gap-3 rounded-md border border-onyx bg-onyx p-4">
          <h2 className="text-sm font-medium">New plan</h2>
          <OrgPicker orgs={orgs} />
          {/* Three controls in one row do not fit a phone, and the select
              carried w-full - 100% of the container - so the row overflowed by
              45px. Stacked below sm, side by side above it. */}
          <div className="flex flex-col gap-3 sm:flex-row">
            <input name="name" aria-label="Plan name" required placeholder="Plan name" className="min-w-0 flex-1 rounded-md border border-iron px-3 py-2 text-sm bg-onyx-2" />
            <input name="price" aria-label="Price" type="number" min="0" step="0.01" placeholder="Price" className="w-full rounded-md border border-iron px-3 py-2 text-sm bg-onyx-2 sm:w-28" />
            <select name="interval" aria-label="Billing interval" defaultValue="month" className="min-w-0 w-full rounded-md border border-iron px-3 py-2 text-sm bg-onyx-2 sm:flex-1">
              {PLAN_INTERVALS.map((i) => (
                <option key={i} value={i}>
                  {i}
                </option>
              ))}
            </select>
          </div>
          <input name="description" aria-label="Plan description" placeholder="Description (optional)" className="w-full rounded-md border border-iron px-3 py-2 text-sm bg-onyx-2" />
          <button className="self-start rounded-md bg-gold px-4 py-2 text-sm font-medium text-black hover:opacity-90">
            Create plan
          </button>
        </form>
      ) : (
        <p className="text-sm text-ash">
          You need a manager+ role in a gym to create plans.
        </p>
      )}
    </main>
  );
}
