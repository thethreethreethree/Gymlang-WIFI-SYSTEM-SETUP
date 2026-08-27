-- ============================================================================
-- LUDUZO — 0067: gym-generated QR codes. Day pass first.
--
-- DIRECTION MATTERS, and it is the opposite of the member pass. members.qr_token
-- (0006) is shown BY a member and scanned BY staff. These codes are displayed by
-- the GYM — printed on the door, the counter, a card — and scanned by whoever
-- walks up, on their own phone. Founder decision 2026-08-28.
--
-- ONE DURABLE CODE PER PURPOSE PER GYM, not a batch of vouchers. Print it once
-- and leave it up; every scan mints a fresh pass for the person scanning. That
-- is how a code on a wall actually behaves, and it extends to the other kinds
-- (sign-in, per-session) without a second model.
--
-- BECAUSE THE CODE IS PUBLIC ONCE PRINTED, two things are built in rather than
-- trusted: the token is rotatable (a poster walks off — rotate and reprint), and
-- every claim is recorded against the gym so staff can see who came in. Rate
-- limiting lives in the application, keyed on the forwarded client address,
-- because SQL cannot see one.
--
-- guest_passes (0003) already models exactly what a day pass is — code, status,
-- issued/expires/redeemed, and a NULLABLE host_member_id. A walk-in is simply a
-- guest pass with no host. Nothing new was needed for the pass itself, which is
-- why nothing new was built for it.
--
-- A12: safe to re-run.
-- ============================================================================

do $$
begin
  if not exists (select 1 from pg_type where typname = 'gym_qr_kind') then
    -- day_pass is live. The other two are declared now so adding them later is a
    -- page, not a migration — the founder listed sign-in and session sign-in.
    create type gym_qr_kind as enum ('day_pass', 'front_desk_signin', 'session_signin');
  end if;
end$$;

create table if not exists gym_qr_codes (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  kind            gym_qr_kind not null,
  token           text not null unique,
  label           text,
  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists idx_gym_qr_org on gym_qr_codes(organization_id, kind);

-- One ACTIVE code per purpose per gym. Rotating deactivates the old row rather
-- than deleting it, so an old claim can still be traced to the poster it came from.
create unique index if not exists uq_gym_qr_active
  on gym_qr_codes(organization_id, kind) where active;

drop trigger if exists trg_gym_qr_updated on gym_qr_codes;
create trigger trg_gym_qr_updated before update on gym_qr_codes
  for each row execute function set_updated_at();

alter table gym_qr_codes enable row level security;

drop policy if exists gym_qr_select on gym_qr_codes;
create policy gym_qr_select on gym_qr_codes for select
  using (organization_id in (select auth_org_ids()));

drop policy if exists gym_qr_write on gym_qr_codes;
create policy gym_qr_write on gym_qr_codes for all
  using (auth_has_org_role(organization_id, array['owner','admin','manager']::app_role[]))
  with check (auth_has_org_role(organization_id, array['owner','admin','manager']::app_role[]));

-- --------------------------------------------------------------- ensure/rotate
-- Returns the active token for a purpose, creating one if absent. Rotating marks
-- the old row inactive FIRST, so the unique-active index is never violated.
create or replace function gym_qr_ensure(p_org uuid, p_kind gym_qr_kind, p_rotate boolean default false)
returns text
language plpgsql security definer set search_path = public as $$
declare v_token text;
begin
  if not auth_has_org_role(p_org, array['owner','admin','manager']::app_role[]) then
    raise exception 'gym_qr_ensure: not authorized for this gym'
      using errcode = 'insufficient_privilege';
  end if;

  if p_rotate then
    update gym_qr_codes set active = false
     where organization_id = p_org and kind = p_kind and active;
  end if;

  select token into v_token from gym_qr_codes
   where organization_id = p_org and kind = p_kind and active;

  if v_token is null then
    -- Long and random. This gets printed and is therefore public; it must not be
    -- guessable by walking the space. Rotation is the answer to a leaked poster.
    v_token := encode(gen_random_bytes(18), 'hex');
    insert into gym_qr_codes (organization_id, kind, token) values (p_org, p_kind, v_token);
  end if;

  return v_token;
end$$;

-- ------------------------------------------------------------- public: the gym
-- The scan lands on a page nobody is signed in to, which therefore cannot read
-- organizations under RLS. This exposes ONLY what the printed poster already
-- shows: the gym's name, logo and brand colours. No member data, no counts.
create or replace function gym_qr_public(p_token text)
returns table (organization_id uuid, gym_name text, settings jsonb, kind gym_qr_kind)
language sql stable security definer set search_path = public as $$
  select o.id, o.name, o.settings, q.kind
  from gym_qr_codes q
  join organizations o on o.id = q.organization_id
  where q.token = p_token and q.active;
$$;

-- ------------------------------------------------------------------- the claim
-- Mints a day pass for whoever scanned. Returns nothing if the token is unknown
-- or rotated — and the caller must not distinguish those two, so a dead poster
-- cannot be told apart from a fabricated token.
create or replace function claim_day_pass(p_token text, p_name text, p_email text)
returns table (pass_code text, gym_name text, expires_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare
  v_org  uuid;
  v_name text;
  v_code text;
  v_tz   text;
  v_exp  timestamptz;
begin
  if p_name is null or length(trim(p_name)) < 2 then
    raise exception 'Please enter your name so the front desk knows who you are.';
  end if;

  select q.organization_id, o.name into v_org, v_name
  from gym_qr_codes q join organizations o on o.id = q.organization_id
  where q.token = p_token and q.active and q.kind = 'day_pass';

  if v_org is null then
    return;
  end if;

  -- Short, readable, and said out loud at a counter, so no O/0/I/1 confusion.
  v_code := substr(upper(translate(encode(gen_random_bytes(8), 'base64'), '+/=OI01l', 'ABCDEFGH')), 1, 8);

  -- A day pass lasts the day it was claimed IN THE GYM'S OWN TIMEZONE. Expiring
  -- at UTC midnight is wrong for most of the world and would cut a Manila
  -- evening session short by eight hours.
  select l.timezone into v_tz
    from locations l
   where l.organization_id = v_org and l.timezone is not null
   limit 1;
  v_tz := coalesce(v_tz, 'UTC');
  v_exp := ((date_trunc('day', now() at time zone v_tz) + interval '1 day') at time zone v_tz);

  insert into guest_passes (organization_id, host_member_id, guest_name, guest_email,
                            code, status, issued_at, expires_at, metadata)
  values (v_org, null, trim(p_name), nullif(trim(coalesce(p_email, '')), ''),
          v_code, 'issued', now(), v_exp,
          jsonb_build_object('source', 'qr_day_pass', 'token', p_token));

  insert into events (organization_id, event_type, subject_type, payload)
  values (v_org, 'guest_pass.claimed', 'guest_pass',
          jsonb_build_object('source', 'qr_day_pass', 'name', trim(p_name)));

  return query select v_code, v_name, v_exp;
end$$;

do $$
declare f text;
begin
  foreach f in array array[
    'gym_qr_public(text)',
    'claim_day_pass(text,text,text)'
  ] loop
    execute format('grant execute on function %s to anon, authenticated', f);
  end loop;
  execute 'grant execute on function gym_qr_ensure(uuid,gym_qr_kind,boolean) to authenticated';
end$$;

-- End of 0067_gym_qr_codes.sql
