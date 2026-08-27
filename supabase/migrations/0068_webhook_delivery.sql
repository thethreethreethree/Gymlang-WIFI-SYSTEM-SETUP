-- ============================================================================
-- LUDUZO — 0068: webhook DELIVERY.
--
-- `webhooks` (registration) has existed since 0030 and nothing ever sent
-- anything: the admin screen said "event delivery requires a background job
-- runner (not implemented)" — the only such marker in 130 server actions. This
-- is that runner's half of the work.
--
-- WHY A QUEUE TABLE AND NOT A DIRECT CALL FROM THE TRIGGER.
-- A trigger that made an HTTP request would run inside the transaction that
-- created the event. A slow or dead receiver would then hold a lock on a
-- member's check-in until it timed out, and a failed POST would roll back the
-- check-in itself. The gym's own operations must never depend on someone else's
-- server being up. So the trigger writes a row; a separate process delivers it.
--
-- RETRIES are recorded, not hidden. attempts, last_error and next_attempt_at all
-- live on the row, so an owner asking "why didn't my integration fire" gets an
-- answer instead of silence.
--
-- 'dead' is a real terminal state. A queue that retries forever becomes the
-- outage it was meant to survive.
--
-- A12: safe to re-run.
-- ============================================================================

do $$
begin
  if not exists (select 1 from pg_type where typname = 'webhook_delivery_status') then
    create type webhook_delivery_status as enum ('pending', 'delivered', 'failed', 'dead');
  end if;
end$$;

create table if not exists webhook_deliveries (
  id              uuid primary key default gen_random_uuid(),
  webhook_id      uuid not null references webhooks(id) on delete cascade,
  organization_id uuid not null references organizations(id) on delete cascade,
  event_id        bigint,
  event_type      text not null,
  payload         jsonb not null,
  status          webhook_delivery_status not null default 'pending',
  attempts        integer not null default 0,
  last_error      text,
  next_attempt_at timestamptz not null default now(),
  delivered_at    timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- The runner's only query: due, not finished, oldest first.
create index if not exists idx_webhook_deliveries_due
  on webhook_deliveries(next_attempt_at)
  where status in ('pending', 'failed');
create index if not exists idx_webhook_deliveries_org
  on webhook_deliveries(organization_id, created_at desc);

drop trigger if exists trg_webhook_deliveries_updated on webhook_deliveries;
create trigger trg_webhook_deliveries_updated before update on webhook_deliveries
  for each row execute function set_updated_at();

alter table webhook_deliveries enable row level security;

-- An owner can SEE their own deliveries — that is the point of recording the
-- error. Nobody writes them through the API; only the trigger and the runner do,
-- and the runner connects as the database owner.
drop policy if exists webhook_deliveries_select on webhook_deliveries;
create policy webhook_deliveries_select on webhook_deliveries for select
  using (auth_has_org_role(organization_id, array['owner','admin']::app_role[]));

-- ------------------------------------------------------------------ enqueue
-- Fan an event out to every active webhook in that gym that asked for its type.
-- An empty event_types array means "everything", which is what an owner who
-- registered a webhook without choosing types plainly meant.
create or replace function webhooks_enqueue()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into webhook_deliveries (webhook_id, organization_id, event_id, event_type, payload)
  select w.id, new.organization_id, new.id, new.event_type,
         jsonb_build_object(
           'id', new.id,
           'type', new.event_type,
           'occurred_at', new.occurred_at,
           'organization_id', new.organization_id,
           'subject_type', new.subject_type,
           'subject_id', new.subject_id,
           'payload', new.payload
         )
    from webhooks w
   where w.organization_id = new.organization_id
     and w.active
     and (w.event_types is null
          or cardinality(w.event_types) = 0
          or new.event_type = any(w.event_types));
  return new;
end$$;

drop trigger if exists trg_events_webhooks on events;
create trigger trg_events_webhooks after insert on events
  for each row execute function webhooks_enqueue();

-- ------------------------------------------------------------------- health
-- What the admin screen shows next to each webhook.
--
-- A24: the counts are computed HERE, over the whole table, not by fetching rows
-- into the page and calling .length on them. A page that fetches 200 rows and
-- counts them reports "200" forever once a gym passes 200 — a number that is
-- wrong in the one direction that matters, and looks authoritative.
--
-- The view carries no RLS of its own; it inherits webhook_deliveries', so an
-- owner sees their own gym's health and nothing else.
drop view if exists webhook_health;
create view webhook_health
with (security_invoker = true) as
select
  w.id                                                             as webhook_id,
  w.organization_id,
  count(d.id) filter (where d.status = 'pending')                  as pending,
  count(d.id) filter (where d.status = 'failed')                   as retrying,
  count(d.id) filter (where d.status = 'dead')                     as dead,
  count(d.id) filter (where d.status = 'delivered')                as delivered,
  max(d.delivered_at)                                              as last_delivered_at,
  (array_agg(d.last_error order by d.updated_at desc)
     filter (where d.last_error is not null))[1]                   as last_error
from webhooks w
left join webhook_deliveries d on d.webhook_id = w.id
group by w.id, w.organization_id;

grant select on webhook_health to authenticated;

-- End of 0068_webhook_delivery.sql
