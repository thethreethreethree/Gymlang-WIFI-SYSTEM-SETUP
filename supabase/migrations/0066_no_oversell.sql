-- ============================================================================
-- LUDUZO — 0066: a gym cannot sell stock it does not have.
--
-- FOUND BY TESTING, not by reading. record_sale did:
--     update products set stock_quantity = stock_quantity - p_quantity ...
-- with no check and no floor. Selling 5 of a product with 1 left succeeded and
-- left stock at -4. A front-desk typo — 50 instead of 5 — silently sold fifty
-- units and corrupted the count, with no error anywhere.
--
-- 02-BACKEND-BLUEPRINT §4: "If your product holds a finite physical or scheduled
-- resource, the check and the write are ONE transaction... if none free -> return
-- a refusal that names what to do next."
--
-- Founder decision 2026-08-28: refuse the sale and say how many are left.
--
-- TWO defences, deliberately:
--   1. the function refuses, with a message a person at a counter can act on
--   2. a CHECK constraint, so NO path can produce negative stock — not a future
--      admin screen, not a manual UPDATE, not the next function someone writes.
--      The function is the good error message; the constraint is the guarantee.
--
-- NULL stock_quantity means "not tracked" and is left alone. A CHECK passes on
-- NULL, and the function skips the check, so a gym selling services rather than
-- countable goods is unaffected.
--
-- A12: safe to re-run.
-- ============================================================================

-- Nothing should be negative today (verified before writing this), but the
-- constraint cannot be added over bad data, and a migration that fails on
-- someone else's database is not idempotent in any useful sense.
update products set stock_quantity = 0 where stock_quantity < 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'products'::regclass and conname = 'products_stock_quantity_check'
  ) then
    alter table products add constraint products_stock_quantity_check
      check (stock_quantity is null or stock_quantity >= 0);
  end if;
end$$;

create or replace function record_sale(p_product_id uuid, p_quantity integer)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_prod products%rowtype;
  v_amount integer;
  v_invoice uuid;
begin
  if v_uid is null then raise exception 'record_sale: not authenticated'; end if;
  if p_quantity is null or p_quantity < 1 then raise exception 'record_sale: quantity must be >= 1'; end if;

  -- FOR UPDATE: the check and the write are one transaction. Two tills hitting
  -- the last unit must not both succeed — the second blocks here, then sees the
  -- stock the first one left behind.
  select * into v_prod from products where id = p_product_id for update;
  if not found then raise exception 'record_sale: product not found'; end if;

  if not auth_has_org_role(v_prod.organization_id,
       array['owner','admin','manager','front_desk']::app_role[]) then
    raise exception 'record_sale: not authorized for this gym' using errcode = 'insufficient_privilege';
  end if;

  -- NULL stock means the product is not stock-tracked; only count what is counted.
  if v_prod.stock_quantity is not null and v_prod.stock_quantity < p_quantity then
    raise exception
      'Only % left in stock for %. Reduce the quantity, or correct the stock count first.',
      v_prod.stock_quantity, v_prod.name
      using errcode = 'check_violation';
  end if;

  v_amount := v_prod.price_cents * p_quantity;

  update products set stock_quantity = stock_quantity - p_quantity where id = p_product_id;

  insert into invoices (organization_id, amount_cents, currency, status, paid_at, metadata)
  values (v_prod.organization_id, v_amount, v_prod.currency, 'paid', now(),
          jsonb_build_object('product_id', p_product_id, 'quantity', p_quantity, 'kind', 'pos_sale'))
  returning id into v_invoice;

  insert into events (organization_id, actor_id, event_type, subject_type, subject_id, payload)
  values (v_prod.organization_id, v_uid, 'sale.recorded', 'product', p_product_id,
          jsonb_build_object('quantity', p_quantity, 'amount_cents', v_amount, 'invoice_id', v_invoice));

  return v_invoice;
end$$;

-- End of 0066_no_oversell.sql
