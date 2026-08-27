"use client";

/**
 * Print the page.
 *
 * A client component purely so one browser API can be called — the QR page
 * itself stays a server component, which matters because it renders the codes
 * server-side and must never ship a gym's token to the browser as data.
 */
export function PrintButton({ label = "Print this code" }: { label?: string }) {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="rounded-md bg-gold px-4 py-2.5 text-sm font-semibold text-obsidian transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/60 active:brightness-95"
    >
      {label}
    </button>
  );
}
