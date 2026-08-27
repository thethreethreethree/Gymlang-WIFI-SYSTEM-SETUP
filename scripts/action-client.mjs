/**
 * Submit a Next.js server action the way a browser with JavaScript disabled does.
 *
 * Server actions have no callable URL and their ids are build-generated hashes,
 * which is why nothing had ever tested them. The way in is the progressive-
 * enhancement path: Next renders each id into the page as `$ACTION_ID_<hash>`
 * so a no-JS form can still submit — a plain multipart POST to the page's own
 * URL carrying that id as a field.
 *
 * The ids come from the build's own server-reference-manifest, so they cannot
 * drift from the code the way a hand-copied hash would.
 *
 * Shared by scripts/actions.test.mjs and scripts/actions-full.test.mjs. One copy
 * on purpose: two copies of this would drift, and the stale one would be the
 * suite still reporting green.
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

/** name -> { id, route } for every server action in the build. */
export function loadActions() {
  const manifest = require("../.next/server/server-reference-manifest.json").node;
  const byName = new Map();
  for (const [id, v] of Object.entries(manifest)) {
    const route = Object.keys(v.workers ?? {})[0] ?? "";
    const w = Object.values(v.workers ?? {})[0] ?? {};
    if (w.exportedName && !byName.has(w.exportedName)) byName.set(w.exportedName, { id, route });
  }
  return byName;
}

/** "app/(app)/dashboard/tasks/page" -> "/dashboard/tasks" */
export function urlFor(route) {
  return "/" + route.replace(/^app\//, "").replace(/\((app|auth)\)\//g, "").replace(/\/page$/, "");
}

/**
 * Build a submitter bound to one base URL.
 *
 * Returns { status, location, error } where `error` is the message a real user
 * would have read: these actions report failure by redirecting with ?error=,
 * so the redirect target IS the result.
 */
export function makeSubmit(base, actions = loadActions()) {
  const BASE = base.replace(/\/$/, "");
  return async function submit(actionName, fields, cookie) {
    const act = actions.get(actionName);
    if (!act) throw new Error(`no server action named ${actionName} in the build manifest`);

    const fd = new FormData();
    fd.set(`$ACTION_ID_${act.id}`, "");
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined || v === null) continue;
      fd.set(k, v instanceof Blob ? v : String(v));
    }

    const res = await fetch(BASE + urlFor(act.route), {
      method: "POST",
      redirect: "manual",
      // Next refuses an action whose Origin does not match its Host. That is
      // CSRF protection, and a browser sends it too.
      headers: { cookie, origin: BASE },
      body: fd,
    });
    const location = res.headers.get("location") ?? "";
    const q = location.includes("?") ? new URLSearchParams(location.split("?")[1]) : new URLSearchParams();
    return { status: res.status, location, error: q.get("error") };
  };
}
