-- ============================================================================
-- LUDUZO — 0069: tenant erasure.
--
-- Authorised by AMD-007 (docs/amendments/AMD-007-tenant-erasure.md), ratified
-- 2026-08-27. Do not widen this without a further amendment; §7.4 makes an edit
-- without a backing amendment a violation that must be reverted.
--
-- THE PROBLEM THIS FIXES.
-- events.organization_id cascades from organizations, and events.actor_id is
-- ON DELETE SET NULL from PROFILES (not auth.users — profiles is what the FK
-- actually names, and profiles.id itself cascades from auth.users, so deleting a
-- person reaches events two hops away). The append-only trigger refused both the
-- cascade DELETE and the SET NULL UPDATE, so no organization and no user could
-- be deleted by any means at all — not by the app, not by SQL, not by an
-- operator. A gym that cancels could not be offboarded and a person asking to
-- be erased could not be erased.
--
-- THE SHAPE OF THE EXCEPTION.
-- §3.1 protects a LIVE tenant's history from being rewritten. Retiring a whole
-- tenant is a different act: afterwards there is no state to derive and no
-- analysis to run. So deletion is permitted only for a whole tenant, only from
-- inside the two functions below, and never for one row.
--
--   UPDATE on events   forbidden, absolutely, with NO exception path
--   DELETE of one event forbidden
--   DELETE of a whole tenant's events   permitted, audited, from here only
--
-- The flag the trigger reads is set with `set_config(..., true)` — transaction
-- scoped. It cannot leak to the next statement, let alone the next request.
--
-- A12: safe to re-run.
-- ============================================================================

-- ------------------------------------------------------- the surviving record
-- Deliberately has NO foreign key to organizations. Its whole purpose is to
-- outlive the row it describes; a reference would take it down with the tenant
-- and leave the act of erasure unrecorded — which is the one outcome that would
-- make this a softening of §3.1 rather than a relocation of it.
create table if not exists erasures (
  id                uuid primary key default gen_random_uuid(),
  subject_kind      text not null check (subject_kind in ('organization','user')),
  subject_id        uuid not null,
  subject_label     text,
  reason            text not null,
  performed_by      uuid,
  events_removed    integer not null default 0,
  performed_at      timestamptz not null default now()
);

create index if not exists idx_erasures_subject on erasures(subject_kind, subject_id);

-- Only the database owner reads or writes this. It is an operator's record, not
-- a tenant's — an erased tenant has nobody left to read it, and another tenant
-- has no business seeing it.
alter table erasures enable row level security;
revoke all on erasures from authenticated, anon;

-- ------------------------------------------------- the actor reference itself
-- events.actor_id -> profiles was ON DELETE SET NULL. That SET NULL is an UPDATE
-- on events, and AMD-007 grants UPDATE no exception whatsoever. So the FK and
-- §3.1 were in latent contradiction from 0001 onward: the constraint's declared
-- behaviour was one the trigger could never allow to run. Deleting any person
-- was impossible for that reason alone, and nobody had traced it.
--
-- Resolved HERE, once, in the open — not inside a function where it would be a
-- silent schema change on first use. The constraint is dropped and NOT replaced.
-- events.actor_id becomes a plain uuid that may point at a profile which no
-- longer exists, and that is the correct reading of what happened: the person is
-- gone; the gym's record of its own operation is not the person's to remove.
--
-- Everything else that references profiles ON DELETE SET NULL (members, tasks,
-- leads, refunds and eight more) is untouched — those are ordinary tables where
-- SET NULL is a permitted UPDATE and the reference should indeed be cleared.
alter table events drop constraint if exists events_actor_id_fkey;

-- ------------------------------------------------------------- the gatekeeper
-- Replaces the 0001 version. UPDATE is refused unconditionally; DELETE is
-- refused unless this transaction is inside a sanctioned erasure of exactly the
-- tenant this row belongs to.
create or replace function events_block_mutation()
returns trigger language plpgsql as $$
declare
  erasing text;
begin
  if tg_op = 'UPDATE' then
    -- No exception exists, by design. An event's content is never corrected;
    -- a correcting event is appended instead.
    raise exception 'events is append-only (CLAUDE.md §3.1): UPDATE is not permitted';
  end if;

  erasing := nullif(current_setting('app.erasing_org', true), '');

  -- Not inside an erasure at all.
  if erasing is null then
    raise exception 'events is append-only (CLAUDE.md §3.1): DELETE is not permitted outside a sanctioned erasure (AMD-007)';
  end if;

  -- Inside an erasure, but of a DIFFERENT tenant. This is the check that makes
  -- "erase org A" incapable of reaching org B's history even by accident: the
  -- whole transaction aborts rather than deleting the row.
  if old.organization_id is distinct from erasing::uuid then
    raise exception 'erasure of % may not delete an event belonging to % (AMD-007 §3.2)', erasing, old.organization_id;
  end if;

  return old;
end$$;

-- The 0001 triggers already point at this function; recreated here so the file
-- is replayable from any state (A12) rather than assuming 0001 ran first.
drop trigger if exists trg_events_no_update on events;
create trigger trg_events_no_update before update on events
  for each row execute function events_block_mutation();
drop trigger if exists trg_events_no_delete on events;
create trigger trg_events_no_delete before delete on events
  for each row execute function events_block_mutation();

-- ------------------------------------------------------------ erase an org
-- Removes a gym and everything that cascades from it. Returns the audit row id,
-- so a caller that gets a result knows the act was recorded, not merely done.
create or replace function erase_organization(org uuid, reason text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  label   text;
  n       integer;
  audit   uuid;
  actor   uuid := auth.uid();
begin
  if reason is null or btrim(reason) = '' then
    -- An erasure with no stated reason is an erasure nobody can review later.
    raise exception 'a reason is required to erase an organization';
  end if;

  select name into label from organizations where id = org;
  if label is null then
    raise exception 'no such organization';
  end if;

  select count(*) into n from events where organization_id = org;

  -- Counted and recorded before the delete, because after it there is nothing
  -- left to count. Both statements are in one transaction, so the audit row and
  -- the erasure stand or fall together — there is no path that erases a tenant
  -- without recording it, and none that records an erasure that did not happen.
  insert into erasures (subject_kind, subject_id, subject_label, reason, performed_by, events_removed)
  values ('organization', org, label, btrim(reason), actor, n)
  returning id into audit;

  -- Transaction-scoped. The trigger checks this and nothing else grants it.
  perform set_config('app.erasing_org', org::text, true);
  delete from organizations where id = org;
  perform set_config('app.erasing_org', '', true);

  return audit;
end$$;

revoke all on function erase_organization(uuid, text) from public, anon, authenticated;

-- ------------------------------------------------------------ erase a user
-- A person, rather than a gym. Their events are NOT deleted — an event recording
-- that a class was attended is the gym's record of its own operation, not the
-- individual's property. What is removed is the identity and everything that
-- names them; actor_id is left dangling by deleting the auth.users row, which
-- the schema already handles.
--
-- This function does NOT need the erasure flag: it deletes no events. It became
-- possible only because the events.actor_id constraint was dropped above.
create or replace function erase_user(target uuid, reason text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  label text;
  audit uuid;
  actor uuid := auth.uid();
  owned uuid;
begin
  if reason is null or btrim(reason) = '' then
    raise exception 'a reason is required to erase a user';
  end if;

  select email into label from auth.users where id = target;
  if label is null then
    raise exception 'no such user';
  end if;

  -- Refuse to strand a gym. If this person is the last owner of an organization,
  -- the caller must decide what happens to it first — erasing them would leave a
  -- gym nobody can administer, which is worse than the request being refused.
  select om.organization_id into owned
    from organization_members om
   where om.user_id = target and om.role = 'owner' and om.status = 'active'
     and not exists (
       select 1 from organization_members o2
        where o2.organization_id = om.organization_id
          and o2.role = 'owner' and o2.status = 'active'
          and o2.user_id <> target)
   limit 1;
  if owned is not null then
    raise exception 'this person is the only owner of organization % — transfer ownership or erase the organization first', owned;
  end if;

  insert into erasures (subject_kind, subject_id, subject_label, reason, performed_by, events_removed)
  values ('user', target, label, btrim(reason), actor, 0)
  returning id into audit;

  -- No schema change happens here. The events.actor_id constraint was already
  -- dropped by this migration, above, so deleting the person cascades to their
  -- profile and simply leaves events.actor_id pointing at an id that no longer
  -- resolves — no UPDATE on events is attempted, and none would be permitted.
  delete from auth.users where id = target;

  return audit;
end$$;

revoke all on function erase_user(uuid, text) from public, anon, authenticated;

-- End of 0069_tenant_erasure.sql
