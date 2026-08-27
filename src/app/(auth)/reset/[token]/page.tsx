import Image from "next/image";
import Link from "next/link";
import { submitReset } from "./actions";
import { resetIsValid } from "@/lib/auth";
import { ThemeToggle } from "@/components/ThemeToggle";

/**
 * Its own title, rather than inheriting the site's. Browser tabs, bookmarks and
 * a shared link all read this, and until now every route read the same thing.
 */
export const metadata = {
  title: "Choose a new password",
  description: "Set a new password for your LUDUZO account.",
};


/**
 * Choose a new password.
 *
 * The link is checked BEFORE the form renders. An expired or already-used link
 * says so immediately, rather than letting someone type a password twice and
 * then telling them it was pointless — 04-CONTENT-AND-MEDIA §5: say what went
 * wrong and how to fix it, at the moment it can still be acted on.
 */
export default async function ResetPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { token } = await params;
  const { error } = await searchParams;
  const valid = await resetIsValid(token);

  return (
    <main className="relative flex flex-1 items-center justify-center p-8">
      <div className="absolute right-6 top-6">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-sm">
        <Link href="/" className="flex items-center gap-2">
          <Image src="/brand/luduzo_helmet_white.svg" alt="LUDUZO" width={28} height={28} className="hidden dark:block" />
          <Image src="/brand/luduzo_helmet.svg" alt="LUDUZO" width={28} height={28} className="block dark:hidden" />
          <span className="font-display font-extrabold tracking-widest">LUDUZO</span>
        </Link>

        {!valid ? (
          <>
            <h1 className="mt-6 text-h1 text-bone">That link has expired</h1>
            <p className="mt-2 text-sm text-ash">
              Reset links work once and last an hour. Ask for a new one and it will arrive in
              a moment.
            </p>
            <Link
              href="/forgot"
              className="mt-6 inline-block rounded-md bg-gold px-4 py-2.5 text-sm font-semibold text-obsidian transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/60"
            >
              Send a new link
            </Link>
          </>
        ) : (
          <>
            <h1 className="mt-6 text-h1 text-bone">Choose a new password</h1>

            {error ? (
              <p className="mt-4 rounded-md border border-loss/40 bg-loss/10 px-3 py-2 text-sm text-loss">
                {error}
              </p>
            ) : null}

            <div className="mt-6 rounded-md border border-onyx bg-onyx p-5">
              <form action={submitReset} className="space-y-4">
                <input type="hidden" name="token" value={token} />
                <div>
                  <label htmlFor="password" className="block text-sm text-ash">
                    New password
                  </label>
                  <input
                    id="password"
                    name="password"
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    className="mt-1 w-full rounded-md border border-iron bg-onyx-2 px-3 py-2 text-sm text-bone outline-none focus-visible:border-gold focus-visible:ring-2 focus-visible:ring-gold/40"
                  />
                  {/* State the rule up front rather than only on rejection. */}
                  <p className="mt-1 text-[11px] text-ash-dim">At least 8 characters.</p>
                </div>
                <div>
                  <label htmlFor="confirm" className="block text-sm text-ash">
                    Confirm new password
                  </label>
                  <input
                    id="confirm"
                    name="confirm"
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    className="mt-1 w-full rounded-md border border-iron bg-onyx-2 px-3 py-2 text-sm text-bone outline-none focus-visible:border-gold focus-visible:ring-2 focus-visible:ring-gold/40"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full rounded-md bg-gold px-4 py-2.5 text-sm font-semibold text-obsidian transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/60 active:brightness-95"
                >
                  Update password
                </button>
              </form>
            </div>

            <p className="mt-4 text-center text-[11px] text-ash-dim">
              Updating your password signs out every device currently using this account.
            </p>
          </>
        )}
      </div>
    </main>
  );
}
