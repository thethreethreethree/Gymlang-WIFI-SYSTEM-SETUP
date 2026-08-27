# LUDUZO — handover

**Live:** https://luduzo.snapaweb.com
**Also serving:** https://luduzo.178.104.130.122.nip.io — the staging name, kept
deliberately so links and bookmarks made before the move still work. One
certificate covers both. Retiring it is a decision, not a cleanup task.
**Written:** 2026-08-27, against `07-HANDOVER-GATE.md`, read in full the same day.

This is a checklist run honestly, not a status report. Where something is
unverified it says so — `06-VERIFICATION §9`: name what you did not verify,
without being asked.

---

## 1. What it is

A multi-tenant gym management SaaS. Every gym is an `organization`; a user's
access comes from their `organization_members` row, and **tenant isolation is
enforced in PostgreSQL by 159 RLS policies across 62 tables**, not in application
code. That is the single most important fact about this system: the database, not
the app, is what stops one gym seeing another's members.

It was migrated off Supabase and Vercel on 2026-08-27. Nothing external remains —
no accounts, no third-party services, no recurring cost beyond the box.

## 2. How it is put together

```
            internet
               │ 443
  ┌────────────┴──────────────────────────────────────────┐
  │ Hetzner 178.104.130.122  (also hosts 11 client sites) │
  │                                                        │
  │  nginx ──▶ 127.0.0.1:3113   luduzo.service  (Next 16)  │
  │              │                                         │
  │              ├─▶ 127.0.0.1:3114  luduzo-postgrest      │
  │              │      PostgREST 16.2 — the query layer   │
  │              │      Reads a 60s JWT we mint per request│
  │              │                                         │
  │              ├─▶ 127.0.0.1:5432  PostgreSQL 18.6       │
  │              │      database `luduzo`                  │
  │              │      auth.uid() ← the JWT claim, or     │
  │              │      app.user_id set by lib/db.ts       │
  │              │                                         │
  │              ├─▶ /var/lib/luduzo/files   uploads       │
  │              └─▶ 127.0.0.1:3006  mail relay            │
  └────────────────────────────────────────────────────────┘
```

**Nothing but nginx is reachable from outside.** The app, PostgREST, Postgres and
the relay all bind loopback only. Verified: `curl http://178.104.130.122:3113/`
returns nothing.

**Two doors to the database, and only two** (`src/lib/db.ts`):
`withUser(id, fn)` acts as that user and throws without an identity;
`withAnon(fn)` acts as `anon` and can reach only the named functions in
migrations 0062/0064. There is no exported pool. A query without an identity is
not an error — it is a cross-tenant leak returning 200 — which is why the door
refuses rather than defaults.

## 3. Operating it

**Deploy:** `git push hetzner main`. The `post-receive` hook checks out, runs
`npm ci --include=dev`, builds, applies migrations, restarts, then health-checks
`/login` **for rendered content, not a 200**, and compares a neighbour site to its
pre-change code. It fails loudly rather than half-deploying.

> The hook that RUNS is the copy in `~/luduzo.git/hooks/`. Pushing a change to
> `deploy/post-receive` updates the tree and **not** the running hook — install it
> explicitly. This is the one part of the system that deploying cannot fix.

| Task | Command (on the box, as `deploy`) |
|---|---|
| Logs | `journalctl -u luduzo -f` |
| Restart | `sudo systemctl restart luduzo` |
| Migrations | `cd ~/luduzo && set -a && . .env && set +a && npm run db:migrate` |
| Database shell | `psql -h 127.0.0.1 -U luduzo_owner -d luduzo` |
| Backup now | `~/luduzo-backup.sh` |
| Full test suite | `cd ~/luduzo && set -a && . .env && set +a && npm run test:box` |

**Restore from a backup:**
```bash
psql -h 127.0.0.1 -U luduzo_owner -d postgres -c "create database luduzo_restore"
pg_restore -h 127.0.0.1 -U luduzo_owner -d luduzo_restore --no-owner --no-privileges \
  /var/lib/luduzo/backups/<newest>.dump
# check it, THEN swap. Never restore over a live database to "see if it worked".
```

## 3a. Changing the site's hostname

`NEXT_PUBLIC_APP_URL` in `~/luduzo/.env`, then **rebuild**:
`cd ~/luduzo && npm run build && sudo systemctl restart luduzo`. Add the name to
`server_name` in `/etc/nginx/sites-available/luduzo` first, then
`certbot --nginx -d <each name> --expand`. `deploy/phase9-real-domain.sh` does
the whole sequence and baselines the neighbours either side of it.

## 4. Where the secrets live (values are not in this file, or in git)

| What | Where |
|---|---|
| App DB password | `~/luduzo/.env` (0600) and `~/.pgpass` |
| PostgREST JWT secret | `~/luduzo-db/postgrest.conf` (0600) and `~/luduzo/.env` |
| Mail relay API key | `~/luduzo/.env` |
| Postgres owner password | `~/.pgpass` (0600) |
| Box sudo password | `05-DEPLOYMENT-METHOD.md` in the starter kit — **gitignored** |

`.env` is gitignored, and so is the starter-kit folder. Verified: no committed
file contains a credential.

---

## 5. The gate, run honestly

### A · Core flow
- ✅ Signup → session → dashboard **driven in a real browser by the owner**
- ✅ The first-week path (gym → location → member → check-in → check-out) driven
  end to end against the real database, rows read back: 15/15
- ✅ **The capacity race is proven, by racing it.** Two concurrent bookings fired
  at a session with one place: exactly one `booked`, one `waitlisted`, and the
  database agrees with what both callers were told. `book_member_into_session`
  locks the session row with `select ... for update` before counting, and that
  lock holds under real concurrency — not just in the source. `npm run test:race`
- ✅ **The money paths are proven.** POS sale and invoicing: integer cents
  throughout, 2 × 1999 = 3998 exactly, currency carried, sales marked paid,
  events emitted, a stranger refused. `npm run test:money`
- ✅ **Overselling is refused.** Found by testing: `record_sale` had no stock
  check and left stock at −4. Now a row lock, a refusal naming what is left, and
  a CHECK constraint so no other path can go negative either.
- ⚠️ **Untested:** gift cards, payroll, communications, member PWA beyond sign-in
- ⚠️ **Untested:** console errors, because I cannot drive a browser

### B · Admin coverage — the deliverability test
- ✅ Gym identity, locations, capacity, members, classes, plans, invoices, POS,
  inventory, coupons, announcements are all editable in the admin
- ✅ Gym logo and PWA icon uploadable (own disk, magic-byte sniffed)
- ⚠️ **Not verified module by module.** I confirmed the surfaces exist and the
  routes resolve; I did not sit down and change one of each as an owner would.
  This is the deliverability test and it is **not complete**.
- ❌ **Member documents cannot carry a file.** The table is a signing record;
  `file_path` is never written. Assigning and signing works; attaching the actual
  PDF does not exist.

### C · Failure surfaces
- ✅ `global-error.tsx`, `not-found.tsx`, route boundaries for dashboard and portal
- ⚠️ Error copy not reviewed against "states plainly whether anything was charged"

### D · Metadata and discovery
- ✅ `metadataBase` set — verified live: `og:image` now resolves to
  `https://luduzo.178.104.130.122.nip.io/brand/og.png`, absolute rather than
  relative to whatever host happens to render it
- ✅ `robots.txt` — disallows `/dashboard`, `/portal`, `/onboarding`, `/auth`, and
  `/reset` (that last one because a reset URL contains a live credential and must
  never be crawled or retained)
- ✅ `sitemap.xml` — the three genuinely public routes, absolute URLs
- ✅ `lang` attribute present; PWA manifest served per-request at `/portal/manifest`
- ✅ Unique title and description per route, via a `%s · LUDUZO` template —
  verified live: `/login` renders `Sign in · LUDUZO`, `/forgot` renders
  `Reset your password · LUDUZO`, each with its own description
- ✅ Moved to `luduzo.snapaweb.com` 2026-08-28. Verified from outside the box:
  valid certificate, `Sign in · LUDUZO` in the tab, sitemap and `og:image` both
  resolving to the real domain.
- ⚠️ **`NEXT_PUBLIC_APP_URL` is baked in at BUILD time** — confirmed in practice
  during the move. Changing the hostname means editing `.env` **and rebuilding**;
  an `.env` edit plus a restart changes nothing and reads as a caching mystery.

### E · Data safety
- ✅ Scheduled: `luduzo-backup.timer`, 04:40 UTC daily, away from the box's other jobs
- ✅ Run, integrity-checked (TOC parsed), small artefacts rejected, row count logged
- ✅ **Restored from** — data read back out of the artefact, not merely written to it
- ✅ 14-day rolling retention
- ⚠️ **Backups are on the same disk as the database.** That protects against a bad
  change, **not against losing the server.** Copying them off-box is unresolved.
  *This is the written notice `07 §E` requires.*

### F · Security
- ✅ Fails closed with no secret configured
- ✅ Authorisation re-checked inside every action, not only on the page
- ✅ All 5 export routes authorise independently
- ✅ Rate limits on every unauthenticated write: login, signup, password reset —
  and those are the **only** unauthenticated write paths (enumerated, not assumed)
- ✅ Uploads: magic-byte sniffed, 2 MB cap, stored outside the deploy path
- ✅ Exports neutralise leading `= + - @` and emit a UTF-8 BOM
- ✅ No secret in the repository; `.env` and the kit ignored before first commit
- ✅ Bound to loopback, reachable only through nginx
- ✅ HTTPS, valid certificate, `certbot.timer` active

### G · Quality
- ✅ Types check clean; `npm test` passes; `npm run test:box` passes (5 suites)
- ✅ No placeholder copy, invented statistics or fabricated proof
- ❌ **Three viewports not reviewed by eye.** I cannot see the rendered page.
- ❌ **No keyboard pass.** No reduced-motion pass.
- ⚠️ Navigation links not exhaustively resolved

---

## 6. The honest ledger (§H)

**Assumed rather than confirmed by you**
- `scrypt` over argon2 for password hashing — chosen to avoid a native binding
- Rate limits: login 8/5min, signup 5/hour, reset 5/hour
- Session lifetime 30 days; reset links 1 hour, single use
- Relay limits for LUDUZO: 120/hour, 1000/day

**Open blockers**
1. 🔴 **DNS not published** → password-reset email cannot be delivered. Five
   records needed; `luduzo.snapaweb.com` is inactive in the relay until then.
2. 🟡 Off-box backup destination undecided.

**Open decisions you hold**
- The orphan account `Johnsyramos@gmai.com` (no gym) — left as-is
- Should a locker rental whose `ends_on` has passed still count toward MRR? The
  `gym_locker_mrr` view exposes `active_but_ended` so it is visible; the rule was
  **not** changed
- Move from the nip.io hostname to `luduzo.snapaweb.com` (one certbot run once
  the A record resolves)

**Built but not personally exercised**
- Class booking and its capacity race · POS sale · invoicing · gift cards ·
  lockers · payroll · communications · the member PWA beyond sign-in
- Every visual surface — I have never seen this application rendered

---

## 7. Percentage, stated as two halves

`07` forbids a single blended number, so:

**Platform migration off Supabase/Vercel: complete.** No external dependency
remains; 137+ assertions pass against the real box, including 23/23 RLS probes.

**Deliverable to a paying gym: not yet**, and the remainder is:
- *Missing and blocking* — password-reset email (DNS, with you)
- *Genuinely missing, needs a decision* — off-box backups; member-document file
  attachment
- *Not verified rather than missing* — the module-by-module admin walkthrough,
  and every visual, keyboard and responsive check, because I cannot see or
  operate a browser. **That is the largest single block of unverified surface in
  this system, and it needs a human.**
