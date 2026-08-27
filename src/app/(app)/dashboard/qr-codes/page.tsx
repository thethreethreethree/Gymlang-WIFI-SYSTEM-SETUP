import Link from "next/link";
import Image from "next/image";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { renderGymQr, dayPassUrl, type GymBrand } from "@/lib/qr";
import { PrintButton } from "@/components/PrintButton";
import { ensureDayPassCode } from "./actions";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "QR codes",
  description: "Print a day pass code for your door, so a walk-in can sign themselves in.",
};

const MANAGE_ROLES = ["owner", "admin", "manager"];

type Row = {
  role: string;
  organization: { id: string; name: string; settings: GymBrand | null } | null;
};

export default async function QrCodesPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; ok?: string }>;
}) {
  const { error, ok } = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data } = await supabase
    .from("organization_members")
    .select("role, organization:organizations(id, name, settings)");
  const orgs = ((data ?? []) as unknown as Row[]).filter(
    (r) => MANAGE_ROLES.includes(r.role) && r.organization,
  );

  // Existing active codes, if any. A gym with none sees a create button rather
  // than an empty square — an empty state that names the action (04 §4).
  const { data: codeRows } = await supabase
    .from("gym_qr_codes")
    .select("organization_id, token, kind")
    .eq("kind", "day_pass")
    .eq("active", true);
  const codes = new Map(
    ((codeRows ?? []) as { organization_id: string; token: string }[]).map((c) => [
      c.organization_id,
      c.token,
    ]),
  );

  const rendered = await Promise.all(
    orgs.map(async (r) => {
      const org = r.organization!;
      const token = codes.get(org.id);
      if (!token) return { org, token: null, qr: null, url: null };
      const url = dayPassUrl(token);
      return { org, token, url, qr: await renderGymQr(url, org.settings ?? {}) };
    }),
  );

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 p-8">
      <div className="no-print">
        <Link href="/dashboard" className="text-sm text-ash hover:underline">
          ← Dashboard
        </Link>
        <h1 className="mt-1 text-h1 text-bone">QR codes</h1>
        <p className="text-sm text-ash">
          Print this and put it where walk-ins arrive. Someone scans it with their phone
          camera, types their name, and a day pass appears in your Guest passes list.
        </p>
      </div>

      {error ? (
        <p className="no-print rounded-md border border-loss/40 bg-loss/10 px-3 py-2 text-sm text-loss">
          {error}
        </p>
      ) : null}
      {ok ? (
        <p className="no-print rounded-md bg-onyx-2 px-3 py-2 text-sm text-ash">{ok}</p>
      ) : null}

      {rendered.length === 0 ? (
        <p className="rounded-md border border-iron bg-onyx p-6 text-sm text-ash">
          You need to own or manage a gym before you can print codes for it.{" "}
          <Link href="/onboarding" className="text-gold underline">
            Create your gym
          </Link>
          .
        </p>
      ) : null}

      {rendered.map(({ org, token, url, qr }) => {
        const logo = org.settings?.logo_url ?? null;
        return (
          <section key={org.id} className="rounded-md border border-iron bg-onyx p-6">
            <div className="no-print flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-lg font-semibold text-bone">{org.name}</h2>
              <span className="mono text-[11px] uppercase tracking-wider text-ash-dim">
                Day pass
              </span>
            </div>

            {!token || !qr || !url ? (
              <form action={ensureDayPassCode} className="mt-4">
                <input type="hidden" name="organization_id" value={org.id} />
                <p className="text-sm text-ash">
                  No day pass code yet. Creating one gives you a printable code that never
                  expires — you only replace it if the poster goes missing.
                </p>
                <button
                  type="submit"
                  className="mt-3 rounded-md bg-gold px-4 py-2.5 text-sm font-semibold text-obsidian hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/60"
                >
                  Create day pass code
                </button>
              </form>
            ) : (
              <>
                {/* The printable card. Everything else on the page is hidden when
                    printing, so what comes out of the printer is this and nothing
                    more — a poster with a browser header on it is not a poster. */}
                <div
                  className="print-card mx-auto mt-5 flex max-w-sm flex-col items-center gap-4 rounded-lg p-8"
                  style={{
                    background: qr.light,
                    border: `2px solid ${qr.dark}`,
                  }}
                >
                  {logo ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={logo} alt="" width={72} height={72} className="h-16 w-auto object-contain" />
                  ) : null}

                  <p
                    className="text-center text-xl font-extrabold leading-tight"
                    style={{ color: qr.dark }}
                  >
                    {org.name}
                  </p>
                  <p className="text-center text-sm font-medium" style={{ color: qr.dark }}>
                    Day pass — scan to sign in
                  </p>

                  <div className="relative">
                    <Image
                      src={qr.dataUrl}
                      alt={`Day pass QR code for ${org.name}`}
                      width={320}
                      height={320}
                      unoptimized
                      className="h-[280px] w-[280px]"
                    />
                    {logo ? (
                      // Centre logo. Error correction is H, so the modules under
                      // this are recoverable — but only because the plate stays
                      // small. LOGO_MAX_RATIO in lib/qr.ts is why this is 18%.
                      <span
                        className="absolute left-1/2 top-1/2 flex h-[18%] w-[18%] -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-sm"
                        style={{ background: qr.light }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={logo} alt="" className="h-full w-full object-contain p-[2px]" />
                      </span>
                    ) : null}
                  </div>

                  <p className="text-center text-xs" style={{ color: qr.dark, opacity: 0.75 }}>
                    Point your phone camera at this code
                  </p>
                </div>

                <div className="no-print mt-5 flex flex-col gap-3">
                  {!qr.branded ? (
                    <p className="rounded-md border border-iron bg-onyx-2 px-3 py-2 text-xs text-ash">
                      {qr.reason}
                    </p>
                  ) : (
                    <p className="mono text-[11px] text-ash-dim">
                      Printed in your colours · contrast {qr.ratio}:1
                    </p>
                  )}

                  <p className="break-all text-xs text-ash">
                    Or type it in: <span className="mono text-bone">{url}</span>
                  </p>

                  <div className="flex flex-wrap gap-3">
                    <PrintButton />
                    <form action={ensureDayPassCode}>
                      <input type="hidden" name="organization_id" value={org.id} />
                      <input type="hidden" name="rotate" value="true" />
                      <button
                        type="submit"
                        className="rounded-md border border-iron px-4 py-2.5 text-sm text-ash hover:bg-onyx-2 hover:text-bone focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/60"
                      >
                        Replace this code
                      </button>
                    </form>
                  </div>
                  <p className="text-xs text-ash-dim">
                    Replacing stops the printed poster working immediately. Only do it if the
                    code has been copied or the poster has gone missing.
                  </p>
                </div>
              </>
            )}
          </section>
        );
      })}

      {/* Print rules live with the thing they print. */}
      <style>{`
        @media print {
          .no-print { display: none !important; }
          body { background: #fff !important; }
          .print-card { border-width: 1px !important; page-break-inside: avoid; }
        }
      `}</style>
    </main>
  );
}
