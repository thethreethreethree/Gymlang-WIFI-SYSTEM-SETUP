-- ============================================================================
-- LUDUZO — 0065: the aggregates A24 says must not be computed client-side.
--
-- A24 (ThinkerThinker): "a total summed from a .limit(N) or unfiltered read,
-- shown as complete/live" is a latent lie — correct on small data, wrong once
-- real history accrues. Its cure is a SERVER-SIDE aggregate, not a raised limit:
-- raising N per page is the A13 anti-pattern, fixing the instance not the space.
--
-- 0059 did this for points and revenue. This finishes the sweep with the two
-- that were missed, both of which are MONEY the owner reads as fact:
--
--   gift card outstanding liability   summed over .limit(200)
--   locker monthly recurring revenue  summed over .limit(300)
--
-- A gym with 201 gift cards was being told the wrong liability, and nothing on
-- the screen said so.
--
-- EACH VIEW MIRRORS ITS PAGE'S DEFINITION EXACTLY — `active = true` for gift
-- cards, `status = 'active'` for locker rentals. Tightening either one here
-- would change a business rule silently, which is not the agent's call. See the
-- ends_on note below: it is a QUESTION for the founder, not a change.
--
-- Definer views (security_invoker = false), matching every other view in this
-- schema: they aggregate over rows the caller may not read individually and
-- filter by organization themselves, so a caller sees only their own gym.
--
-- A12: safe to re-run. Dropped first — `create or replace view` cannot narrow a
-- view, which is exactly what broke the first full replay of this schema.
-- ============================================================================

drop view if exists gym_gift_card_liability cascade;
create or replace view gym_gift_card_liability
with (security_invoker = false) as
  select
    g.organization_id,
    coalesce(sum(g.balance_cents) filter (where g.active), 0)::bigint as outstanding_cents,
    count(*) filter (where g.active)                                  as active_cards,
    count(*)                                                          as total_cards
  from gift_cards g
  where g.organization_id in (select auth_org_ids())
  group by g.organization_id;

-- NOTE FOR THE FOUNDER, deliberately not acted on:
-- this counts a rental as active on `status` alone, exactly as the page does. A
-- rental whose `ends_on` has passed but whose status was never moved off
-- 'active' still counts toward MRR. Whether an ended rental should drop out
-- automatically is a business rule, and changing it here would be deciding it
-- quietly. Raised as an open question instead.
drop view if exists gym_locker_mrr cascade;
create or replace view gym_locker_mrr
with (security_invoker = false) as
  select
    r.organization_id,
    coalesce(sum(r.monthly_fee_cents) filter (where r.status = 'active'), 0)::bigint as mrr_cents,
    count(*) filter (where r.status = 'active')                                      as active_rentals,
    count(*) filter (where r.status = 'active' and r.ends_on is not null
                       and r.ends_on < current_date)                                 as active_but_ended,
    count(*)                                                                         as total_rentals
  from locker_rentals r
  where r.organization_id in (select auth_org_ids())
  group by r.organization_id;

-- End of 0065_more_aggregate_views.sql
