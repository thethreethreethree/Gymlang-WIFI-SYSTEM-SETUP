import type { Metadata } from "next";
import { Suspense } from "react";
import localFont from "next/font/local";
import "./globals.css";
import { NavigationProgress } from "@/components/NavigationProgress";

// Fonts are VENDORED, not fetched. `next/font/google` downloads the face from a
// third party AT BUILD TIME; 05-DEPLOYMENT-METHOD §12 records that doing so
// "stopped a deploy dead" on a machine that could not reach that host, with an
// error that reads like a code fault rather than a network one. Two further wins:
// the build no longer depends on someone else's uptime, and we stop making a
// third-party request on behalf of every visitor — a privacy question in the EU,
// not only a performance one.
//
// Both files are the LATIN subset of the VARIABLE face, so one file covers the
// whole weight range and `weight` is a range string rather than a list.
// Re-vendor with: curl the css2 URL with a browser UA, take the /* latin */ src.

// Display + UI + body face (design guide §3: Montserrat 500–900, no separate body face).
const montserrat = localFont({
  src: "./fonts/Montserrat-Variable.woff2",
  variable: "--font-montserrat",
  weight: "500 900",
  display: "swap",
});

// Numbers: currency, IDs, counts, timestamps, streaks (design guide §3).
const jetbrains = localFont({
  src: "./fonts/JetBrainsMono-Variable.woff2",
  variable: "--font-jetbrains",
  weight: "400 700",
  display: "swap",
});

/**
 * The absolute base every generated URL is resolved against.
 *
 * Without metadataBase, Next resolves openGraph images, canonical URLs and the
 * share card against localhost — which looks perfectly correct in development
 * and is wrong everywhere else. 05-DEPLOYMENT-METHOD §8: "Without it, sitemap,
 * robots and share-card URLs all point at localhost — a silent failure that
 * looks fine locally and is wrong everywhere else."
 *
 * NEXT_PUBLIC_APP_URL is baked in AT BUILD TIME, so changing it needs a REBUILD,
 * not a restart. The fallback is the current staging hostname rather than
 * localhost, so a build with no environment still produces reachable links.
 */
const SITE_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://luduzo.178.104.130.122.nip.io";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  /**
   * A template, so every page declares only its own short title and the suffix
   * is never repeated by hand. `default` is what a route without its own title
   * inherits — which is now the exception rather than the rule.
   */
  title: {
    default: "LUDUZO — Run your gym like an arena",
    template: "%s · LUDUZO",
  },
  description:
    "Multi-tenant gym management. Memberships, classes, billing, and check-ins in one command center.",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/favicon-32x32.png", type: "image/png", sizes: "32x32" },
    ],
    apple: "/apple-touch-icon.png",
  },
  manifest: "/site.webmanifest",
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "Luduzo" },
  openGraph: {
    title: "LUDUZO — Gym management, reforged",
    description: "Memberships, classes, billing, and check-ins in one command center.",
    images: ["/brand/og.png"],
  },
};

// No-flash theme: set `.dark` BEFORE first paint from the saved choice (localStorage)
// or the OS preference, so there's no light/dark flash on load. Runs synchronously in
// <head>; on any error falls back to dark (the brand default). The member portal pins
// its own `.dark`, so this never overrides per-gym branding.
const THEME_SCRIPT = `(function(){try{var e=localStorage.getItem("luduzo-theme"),d=document.documentElement,useDark=e?e==="dark":window.matchMedia("(prefers-color-scheme: dark)").matches;d.classList.toggle("dark",useDark);}catch(_){document.documentElement.classList.add("dark");}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${montserrat.variable} ${jetbrains.variable} h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col">
        <Suspense fallback={null}>
          <NavigationProgress />
        </Suspense>
        {children}
      </body>
    </html>
  );
}
