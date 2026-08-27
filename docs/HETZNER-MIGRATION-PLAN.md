# LUDUZO — Hetzner independence migration plan

**Status:** DRAFT for approval. Rewritten 2026-08-27 after the previous draft was found to
cite documents it had not read. Capped at 300 lines (`03-ANTI-FAULT` rule 2).

**Sources read IN THIS SESSION**, and nothing here cites anything else as read:
`00-START-HERE`, `01-BUILD-SEQUENCE`, `03-ANTI-FAULT`, `05-DEPLOYMENT-METHOD` (all in full),
`01-CONSTITUTION` (§0–§7 and A1–A9), `AMD-014`, `CAT-003` (opening), and the `C11`/`C13`
entries plus the `nginx`/`deploy` listings from the Website Development repo's residuals queue.

**NOT re-read this session — claims from them are marked `[prior-session]` and must be
re-verified before the phase they govern:** `02-BACKEND-BLUEPRINT`, `06-VERIFICATION`,
`07-HANDOVER-GATE`, `03-DESIGN-BLUEPRINT`, `04-CONTENT-AND-MEDIA`.

---

## 1. Goal and decisions

> *"no longer built with Supabase, and Vercel but now lives in Hetzner"* · *"independent of
> other paid system/service — everything to live in hetzner"* — founder, 2026-08-27

| # | Decision |
|---|---|
| D1 | Own Postgres, **keep the 132 RLS policies**, own auth sets the database identity |
| D2 | Own mail — the Postfix/OpenDKIM relay already running on the box |
| D3 | **Transactional mail only** through the relay |
| D4 | `ThinkerThinker.md` is the authoritative asset library |
| D5 | **PostgREST on the box** — all 338 query call sites stay as written |
| D6 | A small **migration runner** tracked in `schema_migrations` |
| D7 | Host at **`luduzo.snapaweb.com`**, its own nginx vhost |
| D8 | Deploy by **`git push`** to a bare repo + `post-receive` hook |

## 2. What the record already decided — and my first draft contradicted

From the Website Development repo's residuals queue, read this session:

> **C13** — *"A browser will not send a `secure` cookie over `http://`. Sign-in succeeds
> server-side, sets a cookie the browser then refuses to return, and the next request is
> anonymous. The user is bounced back to `/login` having just entered correct credentials,
> with no error anywhere — the most confusing shape a login failure can take."*
>
> *"**PHASE 1 is not a deployment path for this application.** … Deploy PHASE 2 (domain +
> HTTPS) from the start, or do not expose it."* — severity: **pre-deploy blocker**

LUDUZO is a cookie-authenticated login app. **This applies to it identically.** My first
draft deployed the app first and added TLS last, which is the exact ordering C13 forbids.
Also open in that queue and owned by the founder: *"The Hetzner runbook's port registry is
WRONG, and it governs other projects"* (2026-08-13), and *"Autonomy includes deploys to a
box hosting a live client site"*.

## 3. Observed state of the box — 2026-08-27

| Fact | Observed |
|---|---|
| OS / Node / Postgres | Ubuntu 26.04 LTS · Node **v22.23.1** · **PostgreSQL 18.6** on 127.0.0.1:5432 |
| Memory / disk | 7.6 Gi total, 4.5 Gi available, 4 Gi swap · 55 G free |
| Ports listening | 22 53 80 443 3000–3008 3105 3110 3111 3112 5335 5432 8891 10025 |
| Live sites | **11** · vhosts: bakau find-my-ride ha-giang-loop-demo layas segara shaggydogspa snapaweb-agents snapaweb.com starcitylcm |
| Mail relay | postfix · opendkim · mailrelay-api `active`; `/healthz` ok; outbound :25 open; PTR `mail.snapaweb.com` |
| DNS | `snapaweb.com`, `www`, `mail` → 178.104.130.122. **No wildcard.** NS: Namecheap |
| `luduzo.snapaweb.com` | **Absent from the authoritative zone** (control: `mail.snapaweb.com` resolves in the same query) |
| SSH from here | **Timing out** since ~06:40. Link healthy to other hosts. Probable cause: this IP rate-limited after many connections |

**The survey is incomplete** and §05 §1 names exactly what is missing: `PORT=` in
`/etc/systemd/system/` and `/home/deploy/*/.env`, `127.0.0.1:<port>` in `/etc/nginx/`, and
`ufw status`. Only the listening check ran. So **3113 is a candidate, not an assignment** —
and §05 §1 warns the survey goes stale in minutes: six ports appeared here in four days.
Re-survey and bind-test immediately before writing the service file.

## 4. What is coupled to Supabase, measured

| Surface | Size | Treatment |
|---|---|---|
| Client construction | 4 files | Repoint at PostgREST — §7 |
| Query call sites | **338 `.from()` / 96 files**; 215 selects (**69 nested embeds**, ≤3 deep, FK hints) | Unchanged — §7 |
| RPCs | 14 | Unchanged — plain Postgres functions |
| Auth | 131 `getUser` + signUp/signIn/signOut/exchangeCode | §6 |
| **RLS model** | **132 policies · 45 tables · 68 definer fns · 65 triggers · 8 views · 3,989 SQL lines** | Preserved — §5 |
| Supabase Storage | 2 buckets · 18 SQL refs · 2 app calls | §8 |
| Realtime | **zero** | — |

Swept mechanically: only `pgcrypto` and `storage.*` (2 files) are Supabase-specific.
**59 of 61 migrations run unchanged.** No realtime, vault, pg_net, `auth.jwt()`, uuid-ossp
or pg_cron anywhere.

`0004_documents.sql` lines 121–152 are removed (keep `auth_org_ids_for_roles()`);
`0061_brand_bucket.sql` is replaced wholesale. The rules those 72 lines encode, which §8
must reproduce **exactly**:

| Object | Read | Write / delete |
|---|---|---|
| `member-documents/<org_id>/<member_id>/<file>` | any **active member of that org** | **owner · admin · manager · front_desk** |
| `brand/<org_id>/logo-*.<ext>` | **public, no session** | **owner · admin** of that org |

## 5. The identity replacement

Every policy calls `auth.uid()`, which in Supabase reads a GoTrue JWT claim. Remove GoTrue
and it evaluates to NULL — which does not error, it silently returns zero rows.

`db/0000_bootstrap.sql` (written) creates an `auth.users` whose columns were **enumerated
mechanically** from every `insert into auth.users` across 23 probe files, so the probes run
unchanged, plus:

```sql
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::json ->> 'sub',  -- PostgREST
    nullif(current_setting('app.user_id', true), '')                          -- direct SQL
  )::uuid $$;
```

Roles `anon` / `authenticated` / `service_role` (NOLOGIN, **no BYPASSRLS** — nothing needs
it; the table owner bypasses natively, which is what probe Test 5 relies on). Login roles
`luduzo_authenticator` (PostgREST) and `luduzo_app` (direct SQL), neither superuser.

**The single leak point.** `lib/db.ts` exports only `withUser(userId, fn)` and
`withServiceRole(reason, fn)` — no raw pool. `withUser` throws on a falsy id.

`[prior-session]` §02 also requires: the connection cached on `globalThis`, `pg` marked
**external** in `next.config.ts`, and a *stated* reason for Postgres over SQLite. The stated
reason: 3,989 lines of existing schema whose tenant isolation is enforced by 132 Postgres RLS
policies already verified live; SQLite has no RLS, so porting means re-implementing the
entire authorization model in application code.

## 6. Auth service

Argon2id; opaque session tokens in `auth.sessions`; cookie `HttpOnly; Secure; SameSite=Lax`
with an expiry; rotation on privilege change; fails closed with no secret configured;
constant-time comparison; one message for all failure modes.

**`Secure` is why §9's ordering is not negotiable** — see C13 above.

**Rate limiting is absent from the entire codebase** (grep: zero hits). `[prior-session]`
§02 §6 requires a `rate_events` **table, not memory**, because the process restarts on every
deploy. Applied to login, signup, reset **and** the member claim-by-email lookup (`0015`),
which is an enumeration oracle without one.

Preserved flows: signup · login · logout · confirm exchange · `link_my_member_records`.
Password reset is **added**.

## 7. Query layer — PostgREST

The reference implementation of the dialect `supabase-js` already speaks: independent free
software, one Go binary, one systemd unit, no account. All 338 call sites including the 69
embeds keep working; three files change. It replaces an internet round-trip with a loopback
call. `server-host = 127.0.0.1`, **never proxied by nginx**.

## 8. Files

Stored **outside the deploy path** so shipping code cannot delete an owner's uploads:
`UPLOADS_DIR=/var/lib/luduzo/files`, created on deploy, served by nginx `alias`.
`brand/` is a public alias; `member-documents/` is served **only** through an authenticated
route handler that checks the `documents` row first. `[prior-session]` §02 §11 also requires
magic-byte sniffing, a size cap stated in the error text, and timestamped stored filenames.

## 9. Deployment — HTTPS FIRST, then the app

**The corrected order. TLS exists before the app is ever reachable.**

1. **HTTPS endpoint first.** Either the A record (§10) resolves, or — per §05 §3 — use a
   wildcard-DNS hostname (`<label>.178.104.130.122.nip.io`) which resolves publicly, so a CA
   will issue for it. **This removes DNS from the critical path entirely**: real HTTPS with
   no DNS access, swapped to the real domain later with one certificate command. Caveats to
   state: some corporate/ISP resolvers filter those domains, and it is visibly not a brand —
   a staging URL, not a launch identity.
2. nginx vhost + certbot. **Baseline every neighbour's response code BEFORE this change**
   (§05 §9) — a *changed* code is the alarm, not a non-200; some answer 307/401 by design.
   Probe by what the config binds, not by parsing `server_name`; re-check any `000` twice
   and from the box, since a flaky link reads identically to an outage.
3. Bare repo `~/luduzo.git` + `post-receive` hook copied from the working one. `git push`.
4. App bound to **loopback**, reached only through the proxy. **Never `ufw allow <port>`.**

**systemd unit — corrected against §05 §4, read this session:**

- `Restart=always`, **not** `on-failure` — *"`on-failure` does not cover a clean termination
  signal, which is exactly how a site stays down after a careless stop."*
- **`ExecStart=/usr/bin/env npm run start -- -H 127.0.0.1`** — *"Next 16 ignores `HOSTNAME`
  and only `ExecStart=… -- -H 127.0.0.1` actually binds loopback."* Forcing loopback is a
  flag, not an env var.
- `Environment=PORT=<port>` in the **unit**, not only `.env`.
- `enable` as well as `start`; verify with `is-enabled`.
- Confirm it reaches **`active`, not `activating`** — `activating` means restart-looping,
  almost always `EADDRINUSE`. If a smoke-test process is holding the port, kill it **by
  port**, never by the wrapper PID.
- Environment file for secrets, never committed.

**Build traps to close before the first push (§05 §12):**

- **`next/font/google` fetches Montserrat and JetBrains Mono at build time.** §05 §12: *"A
  BUILD THAT FETCHES FROM THE INTERNET IS A BUILD THAT BREAKS ON SOMEONE ELSE'S NETWORK…
  This one stopped a deploy dead."* **Vendor both faces** and load via `next/font/local`.
- `npm ci --include=dev` — the production flag skips devDependencies and the build needs them.
- Pin Node to the box's **v22.23.1**; no `.nvmrc` or `engines` exists today.
- Set the public base URL env var on the server, or sitemap, robots and share cards point at
  localhost. `NEXT_PUBLIC_*` are baked at build time — changing `.env` needs a **rebuild**.
- Confirm the app reads the port from its environment before deploying, not after.
- **Build one site at a time** — 4.5 Gi available, and a production build can want a
  multi-gigabyte heap. Two concurrent builds is how a neighbour goes down.
- Never `pkill` on this box; address services by unit name.
- Writing files: **heredocs break on large content** (§05 §12b) — use editor tooling.

**Rollback, known before it is needed (§05 §11):** stop and disable the unit, remove the
proxy block, `nginx -t`, reload, confirm neighbours match their baseline.

**One-time steps the hook deliberately does not do:** create the database and role · `.env`
on the box · seed · systemd unit · the narrow `sudoers` restart grant · nginx + certbot.
Every app here has its own database and role — `website-dev-sales` uses `wds_app`/`wds` —
and `deploy` has no Postgres role at all, so this is the same one-time step, not a detour.

## 10. DNS — founder action, no longer blocking

Namecheap → snapaweb.com → Advanced DNS. Host **`luduzo`** (not the full name), type **A**,
value **178.104.130.122**, TTL Automatic. **No AAAA** — the box has IPv6 but no sibling
record publishes one and the relay is deliberately `inet_protocols = ipv4`.

Verify: `dig +short luduzo.snapaweb.com` → 178.104.130.122. Per §9 step 1 this is no longer
a blocker; nip.io provides HTTPS meanwhile.

## 11. Backups — same session as the deploy (§05 §10)

Not a later task. Postgres's own online backup command (never a file copy — a live database
in write-ahead mode can capture a torn state), integrity-checked, suspiciously small
artefacts rejected, each run logged with a row count so a silently-empty backup is visible,
rolling retention, scheduled away from other jobs. **Query data back out of the artefact
once** — a backup never restored from is a hypothesis. Tell the founder in writing that a
same-machine backup does not protect against losing the machine.

## 12. Verification — observe, do not assert (§05 §9)

- All 14 RLS probes pass as `luduzo_app`, not as owner. A deliberate cross-tenant read is
  attempted and **fails** — a gate not shown to bite has not been tested.
- Every public route responds **from my machine**, not just from inside the box.
- The core interaction completes: sign in, submit, **confirm the row**.
- Admin routes redirect when signed out.
- Neighbours match their **pre-change baseline**.
- Service `enabled` and survives a restart; certificate valid and its **renewal timer active**.
- A real confirmation email arrives in a real inbox — not a 202 from the relay.
- If I did not exercise it, the word is **untested**.

## 13. Sequence

| Phase | Work | Gate |
|---|---|---|
| 0 | Full re-survey; `luduzo` DB + roles + `auth` schema; port `0001` | Probe `0001` 23/23 as `luduzo_app` |
| 1 | `lib/db.ts` fail-closed; `pg` external; connection cached | A forgotten identity throws, demonstrated |
| 2 | PostgREST loopback-only; 3 client files repointed | A 3-deep embed returns identical data |
| 3 | Auth service + rate limiting | Signup→login→logout in a browser; limiter survives a restart |
| 4 | Files, magic-byte sniffing, outside the deploy path | A private doc unreachable without a session |
| 5 | Mail | A real inbox receives a real confirmation |
| 6 | Data + file migration | 14/14 probes pass on migrated data |
| 7 | **HTTPS endpoint, vhost, certbot** — then vendor fonts, bare repo, push, unit | HTTPS live BEFORE the app; neighbour diff empty |
| 8 | Backups + restore test | Data queried back out of an artefact |

## 14. Open items

- **D004** A record — pending, no longer blocking (nip.io path).
- **D005** the one-time `luduzo_owner` / `luduzo` creation — pending, blocks Phase 0.
- **D006** `HETZNER-DEPLOY-RUNBOOK V2.md` governs this box but is not in this tree — the
  §0.1 gap that caused the original misdesign. Founder decision.
- **D008** the survey is incomplete — see §3.
- **SSH from this machine is failing.** Probably self-inflicted rate-limiting. Needs
  checking from the founder's side before Phase 0.
- **Port registry is wrong** and governs other projects — open in the founder's queue.
- `[prior-session]` documents listed at the top must be re-read before their phases.

## 15. Out of scope

Stripe. Bulk announcement mail. Bounce/delivery feedback. Per-gym white-label subdomains.
Retiring PostgREST later. The design-system install — no `DESIGN-CONTRACT.md` exists and
that is a separate decision, not part of the platform move.
