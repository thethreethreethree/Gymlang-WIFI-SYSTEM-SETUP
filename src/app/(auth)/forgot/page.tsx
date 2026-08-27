import Image from "next/image";
import Link from "next/link";
import { requestReset } from "./actions";
import { ThemeToggle } from "@/components/ThemeToggle";

/**
 * Its own title, rather than inheriting the site's. Browser tabs, bookmarks and
 * a shared link all read this, and until now every route read the same thing.
 */
export const metadata = {
  title: "Reset your password",
  description: "Send yourself a link to choose a new LUDUZO password.",
};


export default function ForgotPage() {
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
        <h1 className="mt-6 text-h1 text-bone">Reset your password</h1>
        <p className="mt-2 text-sm text-ash">
          Enter the email you sign in with and we&apos;ll send you a link to choose a new
          password. The link works once and expires in an hour.
        </p>

        <div className="mt-6 rounded-md border border-onyx bg-onyx p-5">
          <form action={requestReset} className="space-y-4">
            <div>
              {/* A placeholder is not a label (02-BACKEND-BLUEPRINT / design law). */}
              <label htmlFor="email" className="block text-sm text-ash">
                Email
              </label>
              <input
                id="email"
                name="email"
                type="email"
                required
                autoComplete="email"
                className="mt-1 w-full rounded-md border border-iron bg-onyx-2 px-3 py-2 text-sm text-bone outline-none focus-visible:border-gold focus-visible:ring-2 focus-visible:ring-gold/40"
              />
            </div>
            <button
              type="submit"
              className="w-full rounded-md bg-gold px-4 py-2.5 text-sm font-semibold text-obsidian transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/60 active:brightness-95"
            >
              Send reset link
            </button>
          </form>
        </div>

        <p className="mt-4 text-center text-sm text-ash">
          <Link href="/login" className="text-gold underline">
            Back to sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
