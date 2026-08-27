-- ============================================================================
-- LUDUZO — 0062 AUTH SERVICE: the pre-session surface, as definer functions.
--
-- Replaces the parts of Supabase GoTrue the app actually used: sign up, sign in,
-- session lifetime, and the rate limiting that GoTrue did for us and this
-- codebase currently has NONE of (grep: zero hits before this migration).
--
-- WHY DEFINER FUNCTIONS AND NOT A PRIVILEGED CONNECTION.
-- Founder decision 2026-08-27, after `withServiceRole` was measured on the box
-- and found not to elevate at all (`luduzo_app`, bypassrls=0, no identity — it
-- could not even read the auth schema). The three ways forward were a BYPASSRLS
-- role, an owner connection string, or this. This one is the only one where the
-- application never gains blanket RLS bypass: `anon` may execute exactly the
-- functions granted below and nothing else, each with a fixed signature.
--
-- It is also how this schema already works — 68 SECURITY DEFINER functions
-- predate this file, and 0021's add_staff_member already does an auth.users
-- lookup this way.
--
-- Every function pins `search_path`. A definer function without one can be
-- hijacked by a caller-controlled search_path — the standard definer footgun.
--
-- A12: safe to re-run.
-- ============================================================================

-- ---------------------------------------------------------------- sessions
-- Opaque random tokens, stored HASHED. If this table leaks, the tokens in it
-- cannot be replayed — the same reason passwords are not stored in the clear.
create table if not exists auth.sessions (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users(id) on delete cascade,
  token_hash    text not null unique,
  issued_at     timestamptz not null default now(),
  expires_at    timestamptz not null,
  last_seen_at  timestamptz not null default now()
);
create index if not exists idx_auth_sessions_user on auth.sessions(user_id);
create index if not exists idx_auth_sessions_exp  on auth.sessions(expires_at);

-- ------------------------------------------------------------ rate limiting
-- 02-BACKEND-BLUEPRINT §6: "Use a table, not memory: the process restarts on
-- every deploy, and an in-memory limiter forgets everything at exactly the
-- moment it matters." Pruned on write so the limiter cannot become the outage.
create table if not exists auth.rate_events (
  id         bigint generated always as identity primary key,
  kind       text not null,
  key        text not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_rate_events_lookup on auth.rate_events(kind, key, created_at);

-- ============================================================================
-- Functions. All SECURITY DEFINER, all search_path-pinned, all granted to anon
-- because they run BEFORE a session exists.
-- ============================================================================

-- Returns the row the app needs to verify a password. The hash leaves the
-- database because argon2 verification happens in the application — that is
-- normal and is why the hash exists. Returns nothing for an unknown email, and
-- the CALLER must not distinguish the two cases in what it tells the user
-- (§7: "Never reveal whether a secret is even configured. One message for all
-- failures.").
create or replace function auth.user_for_login(p_email text)
returns table (id uuid, encrypted_password text, email_confirmed_at timestamptz)
language sql stable security definer set search_path = auth, public as $$
  select u.id, u.encrypted_password, u.email_confirmed_at
  from auth.users u
  where lower(u.email) = lower(trim(p_email));
$$;

-- Sign up. Returns the new id, or NULL if the email is already taken — again
-- without telling the caller which, so the surface cannot be used to enumerate
-- who has an account.
create or replace function auth.register(p_email text, p_hash text, p_full_name text default null)
returns uuid
language plpgsql security definer set search_path = auth, public as $$
declare v_id uuid;
begin
  if p_hash is null or length(p_hash) < 20 then
    raise exception 'refusing to create a user without a password hash';
  end if;
  insert into auth.users (email, encrypted_password, raw_user_meta_data)
  values (trim(p_email), p_hash,
          case when p_full_name is null then '{}'::jsonb
               else jsonb_build_object('full_name', p_full_name) end)
  on conflict do nothing
  returning id into v_id;
  return v_id;   -- NULL when the email already exists
end$$;

-- Create a session. The app generates the token and passes only its hash.
create or replace function auth.session_create(p_user uuid, p_token_hash text, p_ttl interval)
returns timestamptz
language plpgsql security definer set search_path = auth, public as $$
declare v_exp timestamptz;
begin
  v_exp := now() + coalesce(p_ttl, interval '30 days');
  insert into auth.sessions (user_id, token_hash, expires_at)
  values (p_user, p_token_hash, v_exp);
  return v_exp;
end$$;

-- Resolve a session token to a user. Expired rows are deleted on the way past,
-- so the table prunes itself without a scheduled job.
create or replace function auth.session_user(p_token_hash text)
returns uuid
language plpgsql security definer set search_path = auth, public as $$
declare v_user uuid;
begin
  delete from auth.sessions where expires_at < now();
  update auth.sessions set last_seen_at = now()
   where token_hash = p_token_hash and expires_at > now()
  returning user_id into v_user;
  return v_user;   -- NULL = no valid session. Fail closed at the caller.
end$$;

create or replace function auth.session_destroy(p_token_hash text)
returns void
language sql security definer set search_path = auth, public as $$
  delete from auth.sessions where token_hash = p_token_hash;
$$;

-- Rolling-window rate limit. Returns TRUE when the action is allowed, and
-- records it. Prunes its own window on every write (§6).
create or replace function auth.rate_check(
  p_kind text, p_key text, p_limit int, p_window interval
) returns boolean
language plpgsql security definer set search_path = auth, public as $$
declare v_count int;
begin
  delete from auth.rate_events
   where kind = p_kind and created_at < now() - (p_window * 4);

  select count(*) into v_count
    from auth.rate_events
   where kind = p_kind and key = p_key and created_at > now() - p_window;

  if v_count >= p_limit then
    return false;
  end if;

  insert into auth.rate_events (kind, key) values (p_kind, p_key);
  return true;
end$$;

-- ------------------------------------------------------------------ grants
-- Schema USAGE was already granted in db/0000b_grants.sql (a function cannot be
-- called without it). What `anon` and `authenticated` do NOT have is any table
-- privilege: 0000b revokes everything on auth.users from both. So these six
-- functions are the ONLY way either role touches the auth schema, which is the
-- whole point — the definer functions are the interface, the tables are not.
do $$
declare f text;
begin
  foreach f in array array[
    'auth.user_for_login(text)',
    'auth.register(text,text,text)',
    'auth.session_create(uuid,text,interval)',
    'auth.session_user(text)',
    'auth.session_destroy(text)',
    'auth.rate_check(text,text,int,interval)'
  ] loop
    execute format('grant execute on function %s to anon, authenticated', f);
  end loop;
end$$;

-- End of 0062_auth_service.sql
