import { notFound } from "next/navigation";
import { withAnon } from "@/lib/db";
import { okHex, DEFAULT_PRIMARY, DEFAULT_SECONDARY, DEFAULT_BACKGROUND, luminance } from "@/lib/gymTheme";
import { claimDayPass } from "./actions";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Day pass",
  description: "Sign in for a day pass at the gym you are standing in.",
};

type PublicGym = {
  organization_id: string;
  gym_name: string;
  settings: {
    brand_primary?: string;
    brand_secondary?: string;
    brand_background?: string;
    logo_url?: string;
  } | null;
  kind: string;
};

/**
 * The page a walk-in lands on after scanning the poster.
 *
 * Deliberately NOT part of the app shell: no nav, no theme toggle, no sign-in
 * prompt. The person holding this phone has never used LUDUZO, is standing in a
 * doorway, and wants one thing. Everything on screen serves that.
 *
 * It renders in the GYM's colours, not LUDUZO's — this is the gym's front door,
 * and the visitor has no idea what LUDUZO is. Contrast is checked here the same
 * way the printed code checks it, so a pale palette cannot produce an unreadable
 * page any more than it can produce an unscannable code.
 */
export default async function DayPassPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ error?: string; code?: string }>;
}) {
  const { token } = await params;
  const { error, code } = await searchParams;

  const gym = await withAnon(async (db) =>
    db.one<PublicGym>(
      "select organization_id, gym_name, settings, kind::text as kind from gym_qr_public($1)",
      [token],
    ),
  );

  // An unknown or rotated token is a 404, not an error page. There is nothing
  // here and nothing the visitor can do — telling them the token was "rotated"
  // would be information about the gym's operations, not help for them.
  if (!gym?.organization_id || gym.kind !== "day_pass") notFound();

  const s = gym.settings ?? {};
  const primary = okHex(s.brand_primary) ?? DEFAULT_PRIMARY;
  const ground = okHex(s.brand_background) ?? DEFAULT_BACKGROUND;
  const panel = okHex(s.brand_secondary) ?? DEFAULT_SECONDARY;

  // Text has to be legible on whatever the gym chose, so it is derived from the
  // ground rather than assumed. A gym with a white background gets dark text.
  const onGround = luminance(ground) > 0.45 ? "#111111" : "#F4F2EE";
  const onPanel = luminance(panel) > 0.45 ? "#111111" : "#F4F2EE";
  const onPrimary = luminance(primary) > 0.45 ? "#111111" : "#FFFFFF";
  const muted = luminance(ground) > 0.45 ? "#5A5A5A" : "#A9A6A1";

  return (
    <main
      className="flex min-h-screen flex-col items-center justify-center p-6"
      style={{ background: ground, color: onGround }}
    >
      <div className="flex w-full max-w-sm flex-col gap-5">
        <div className="flex flex-col items-center gap-3 text-center">
          {s.logo_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={s.logo_url} alt="" className="h-14 w-auto object-contain" />
          ) : null}
          <h1 className="text-2xl font-extrabold leading-tight" style={{ color: onGround }}>
            {gym.gym_name}
          </h1>
        </div>

        {code ? (
          /* Success. The code is the whole point of the screen, so it is the
             biggest thing on it — this gets read out at a counter, sometimes
             across a room, by someone who has just typed their name in. */
          <div
            className="flex flex-col items-center gap-3 rounded-lg p-7 text-center"
            style={{ background: panel, color: onPanel }}
          >
            <p className="text-sm font-medium">You&apos;re signed in for today</p>
            <p
              className="mono text-4xl font-bold tracking-[0.15em]"
              style={{ color: primary, wordBreak: "break-all" }}
            >
              {code}
            </p>
            <p className="text-sm" style={{ opacity: 0.8 }}>
              Show this code at the front desk. It is valid for the rest of today.
            </p>
          </div>
        ) : (
          <>
            <div
              className="flex flex-col gap-4 rounded-lg p-6"
              style={{ background: panel, color: onPanel }}
            >
              <div>
                <h2 className="text-base font-semibold">Day pass</h2>
                <p className="mt-1 text-sm" style={{ opacity: 0.85 }}>
                  Add your name and the front desk will be expecting you.
                </p>
              </div>

              {error ? (
                <p
                  className="rounded-md px-3 py-2 text-sm"
                  style={{ background: "rgba(220,80,76,0.14)", color: "#E0605C" }}
                >
                  {error}
                </p>
              ) : null}

              <form action={claimDayPass} className="flex flex-col gap-4">
                <input type="hidden" name="token" value={token} />
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="name" className="text-sm font-medium">
                    Your name
                  </label>
                  <input
                    id="name"
                    name="name"
                    required
                    minLength={2}
                    autoComplete="name"
                    autoFocus
                    className="w-full rounded-md px-3 py-2.5 text-base outline-none"
                    style={{
                      background: ground,
                      color: onGround,
                      border: `1px solid ${muted}`,
                    }}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="email" className="text-sm font-medium">
                    Email <span style={{ opacity: 0.7 }}>(optional)</span>
                  </label>
                  <input
                    id="email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    className="w-full rounded-md px-3 py-2.5 text-base outline-none"
                    style={{
                      background: ground,
                      color: onGround,
                      border: `1px solid ${muted}`,
                    }}
                  />
                  <p className="text-xs" style={{ opacity: 0.7 }}>
                    Only so the gym can reach you about your visit.
                  </p>
                </div>
                <button
                  type="submit"
                  className="w-full rounded-md px-4 py-3 text-base font-semibold"
                  style={{ background: primary, color: onPrimary }}
                >
                  Get my day pass
                </button>
              </form>
            </div>
          </>
        )}

        <p className="text-center text-xs" style={{ color: muted }}>
          Powered by LUDUZO
        </p>
      </div>
    </main>
  );
}
