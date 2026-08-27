-- ============================================================================
-- LUDUZO — 0000 BOOTSTRAP: the auth layer that replaces Supabase GoTrue.
--
-- Runs ONCE per database, BEFORE 0001_foundation.sql. Everything the 61
-- migrations and the 14 RLS probes assume Supabase provides, provided by us.
--
-- Governed by: docs/HETZNER-MIGRATION-PLAN.md §6 · ThinkerThinker A12
-- (safe to re-run by construction) · A14 (verify the render path, not the claim).
--
-- DESIGN NOTE — why auth.users looks like this.
-- The column set was ENUMERATED MECHANICALLY from every `insert into auth.users`
-- across supabase/migrations/ and supabase/tests/ (23 probe files touch it), not
-- reasoned about. instance_id / aud / role are Supabase's own columns and are
-- useless to us, but the probes supply them, and the probes must run UNCHANGED —
-- editing a test so it passes against a new implementation destroys its value as
-- evidence (kit 08-LESSONS Shape 8).
-- ============================================================================

create extension if not exists "pgcrypto";

create schema if not exists auth;

create table if not exists auth.users (
  -- Supabase-shaped columns the probes insert. Defaulted so OUR code never
  -- has to supply them and the probes never fail for omitting them.
  instance_id        uuid        not null default '00000000-0000-0000-0000-000000000000',
  aud                text        not null default 'authenticated',
  role               text        not null default 'authenticated',

  id                 uuid        primary key default gen_random_uuid(),
  email              text        not null,
  raw_user_meta_data jsonb       not null default '{}'::jsonb,

  -- Ours. '' means "no password set — cannot sign in". NOT NULL with a default
  -- so probe fixtures (which never supply one) insert cleanly, while the verify
  -- path in the auth service rejects the empty hash explicitly rather than
  -- relying on argon2 to fail on it. Fail closed, visibly.
  encrypted_password text        not null default '',
  email_confirmed_at timestamptz,

  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

-- Case-insensitive uniqueness. Migration 0021 looks users up with
-- `lower(email) = lower(trim(p_email))`, so the index must match that predicate
-- or the lookup does a sequential scan and a duplicate can slip in on case.
create unique index if not exists idx_auth_users_email_lower on auth.users (lower(email));

-- ---------------------------------------------------------------- auth.uid()
-- Two doors, one answer.
--   PostgREST sets request.jwt.claims per request  (the app's read/write path)
--   lib/db.ts sets app.user_id per transaction     (auth service, admin, scripts)
-- Neither policy nor SECURITY DEFINER function has to know which door was used.
-- `true` as the second argument to current_setting means "return NULL if unset"
-- instead of raising — without it, every unauthenticated query would error.
create or replace function auth.uid() returns uuid
  language sql stable as $$
    select coalesce(
      nullif(current_setting('request.jwt.claims', true), '')::json ->> 'sub',
      nullif(current_setting('app.user_id', true), '')
    )::uuid
  $$;

-- ------------------------------------------------------------------- roles
-- Mirrors Supabase's role model exactly, because 29 policies say
-- `TO authenticated` and would otherwise grant to nobody.
-- NOLOGIN: these are switched INTO, never connected as.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  -- Deliberately NOT bypassrls. Supabase's service_role has it, but BYPASSRLS is
  -- a superuser-only attribute and nothing in the 61 migrations or 14 probes
  -- actually requires it — the only two mentions are comments. The privileged
  -- path the probes rely on (0001 probe Test 5, proving the append-only trigger
  -- fires "even for service_role") works because the TABLE OWNER bypasses RLS
  -- natively. Asking for superuser on a box with 11 live client databases, to
  -- get a property we already have, is the wrong trade.
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit;
  end if;
end$$;

-- ---------------------------------------------- role membership for the owner
-- The owning role must be able to SET ROLE into these. Supabase ran as a
-- superuser, which may SET ROLE to anything implicitly; a non-superuser owner
-- cannot without explicit membership.
--
-- Found by probe 0001 failing on the box with:
--     ERROR: permission denied to set role "authenticated"
-- at `set local role authenticated`. That is a finding about the DESIGN, not a
-- broken test — every one of the 14 probes switches role this way, and so does
-- any admin path that needs to act as a specific role. Without this the whole
-- verification suite is unrunnable.
--
-- Safe to re-run: GRANT of an already-held membership is a no-op.
do $$
begin
  execute 'grant anon, authenticated, service_role to ' || quote_ident(current_user);
end$$;

-- auth.users is NOT granted to anon/authenticated. Supabase does not expose it
-- either. The migrations that read it (0015, 0021) do so from SECURITY DEFINER
-- functions, which run as the owner and need no grant. If a probe reports
-- "permission denied for table users", that is a REAL finding about a function
-- that should be definer and is not — do not fix it by adding a grant here.
