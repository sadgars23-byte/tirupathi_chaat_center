-- Add active_queue_id for active/pending orders only.
-- Rules:
-- - Assigns MAX(active_queue_id) + 1 among active/pending orders when an order enters pending/active.
-- - Keeps existing numbers fixed while orders remain active.
-- - Clears active_queue_id to NULL when an order is completed or cancelled.
-- - Once all active orders are completed/cancelled, MAX is NULL so the next active order starts from 1 again.

alter table public.orders add column if not exists active_queue_id integer;

-- Backfill any existing active/pending orders in creation order.
with ranked as (
  select id, row_number() over (order by created_at asc, id asc)::integer as rn
  from public.orders
  where status in ('pending', 'active')
    and active_queue_id is null
)
update public.orders o
set active_queue_id = ranked.rn
from ranked
where o.id = ranked.id;

create or replace function public.manage_active_queue_id_trigger()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_max_id integer;
begin
  if new.status in ('pending', 'active') then
    if tg_op = 'INSERT' or old.status not in ('pending', 'active') or new.active_queue_id is null then
      perform pg_advisory_xact_lock(hashtext('orders_active_queue_id'));
      select coalesce(max(active_queue_id), 0)::integer
      into v_max_id
      from public.orders
      where status in ('pending', 'active')
        and id <> coalesce(new.id, '00000000-0000-0000-0000-000000000000'::uuid);
      new.active_queue_id := v_max_id + 1;
    end if;
  else
    new.active_queue_id := null;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_orders_manage_active_queue_id on public.orders;
create trigger trg_orders_manage_active_queue_id
before insert or update of status on public.orders
for each row
execute function public.manage_active_queue_id_trigger();

-- Update get_sales_report_rpc to include Cash/PhonePe breakdown by category (Chaat incl. parcel vs Cool Drinks).
create or replace function public.get_sales_report_rpc(
  p_from_date date,
  p_to_date date,
  p_prev_from_date date default null,
  p_prev_to_date date default null,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_start timestamptz;
  v_end timestamptz;
  v_prev_start timestamptz;
  v_prev_end timestamptz;
  v_total_sales integer := 0;
  v_completed_orders integer := 0;
  v_parcel_charges integer := 0;
  v_cash_sales integer := 0;
  v_phonepe_sales integer := 0;
  v_cash_parcel integer := 0;
  v_phonepe_parcel integer := 0;
  v_cash_chaat_items integer := 0;
  v_cash_drinks integer := 0;
  v_phonepe_chaat_items integer := 0;
  v_phonepe_drinks integer := 0;
  v_total_items integer := 0;
  v_chaat_sales integer := 0;
  v_drink_sales integer := 0;
  v_avg_order integer := 0;
  v_prev_sales integer := 0;
  v_items jsonb;
  v_daily jsonb;
begin
  perform public.auto_cancel_expired_pending_orders_rpc(p_now);

  v_start := (p_from_date::timestamp at time zone 'Asia/Kolkata');
  v_end := ((p_to_date + 1)::timestamp at time zone 'Asia/Kolkata');

  select
    coalesce(sum(total_paise), 0)::integer,
    count(*)::integer,
    coalesce(sum(parcel_charge_paise), 0)::integer,
    coalesce(sum(case when payment_method = 'cash' then total_paise else 0 end), 0)::integer,
    coalesce(sum(case when payment_method = 'phonepe' then total_paise else 0 end), 0)::integer,
    coalesce(sum(case when payment_method = 'cash' then parcel_charge_paise else 0 end), 0)::integer,
    coalesce(sum(case when payment_method = 'phonepe' then parcel_charge_paise else 0 end), 0)::integer
  into
    v_total_sales,
    v_completed_orders,
    v_parcel_charges,
    v_cash_sales,
    v_phonepe_sales,
    v_cash_parcel,
    v_phonepe_parcel
  from public.orders
  where status = 'completed'
    and completed_at >= v_start
    and completed_at < v_end;

  select
    coalesce(sum(oi.quantity), 0)::integer,
    coalesce(sum(case when oi.category_snapshot = 'chaat_center' then oi.line_total_paise else 0 end), 0)::integer,
    coalesce(sum(case when oi.category_snapshot = 'cool_drinks' then oi.line_total_paise else 0 end), 0)::integer,
    coalesce(sum(case when o.payment_method = 'cash' and oi.category_snapshot = 'chaat_center' then oi.line_total_paise else 0 end), 0)::integer,
    coalesce(sum(case when o.payment_method = 'cash' and oi.category_snapshot = 'cool_drinks' then oi.line_total_paise else 0 end), 0)::integer,
    coalesce(sum(case when o.payment_method = 'phonepe' and oi.category_snapshot = 'chaat_center' then oi.line_total_paise else 0 end), 0)::integer,
    coalesce(sum(case when o.payment_method = 'phonepe' and oi.category_snapshot = 'cool_drinks' then oi.line_total_paise else 0 end), 0)::integer
  into
    v_total_items,
    v_chaat_sales,
    v_drink_sales,
    v_cash_chaat_items,
    v_cash_drinks,
    v_phonepe_chaat_items,
    v_phonepe_drinks
  from public.order_items oi
  join public.orders o on o.id = oi.order_id
  where o.status = 'completed'
    and o.completed_at >= v_start
    and o.completed_at < v_end;

  v_chaat_sales := v_chaat_sales + v_parcel_charges;

  if v_completed_orders > 0 then
    v_avg_order := round(v_total_sales::numeric / v_completed_orders)::integer;
  end if;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  into v_items
  from (
    select
      oi.menu_item_id as "menuItemId",
      max(oi.item_name_snapshot) as "itemName",
      oi.category_snapshot as "category",
      sum(oi.quantity)::integer as "quantitySold",
      sum(oi.line_total_paise)::integer as "totalSalesPaise"
    from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where o.status = 'completed'
      and o.completed_at >= v_start
      and o.completed_at < v_end
    group by oi.menu_item_id, oi.category_snapshot
    order by sum(oi.quantity) desc, sum(oi.line_total_paise) desc, max(oi.item_name_snapshot) asc
  ) t;

  select coalesce(jsonb_agg(row_to_json(d) order by d."dateIst" asc), '[]'::jsonb)
  into v_daily
  from (
    select
      to_char(gs::date, 'YYYY-MM-DD') as "dateIst",
      coalesce(agg.cnt, 0)::integer as "completedOrdersCount",
      coalesce(agg.sales, 0)::integer as "totalSalesPaise"
    from generate_series(p_from_date::timestamp, p_to_date::timestamp, interval '1 day') as gs
    left join (
      select
        (completed_at at time zone 'Asia/Kolkata')::date as ist_date,
        count(*)::integer as cnt,
        coalesce(sum(total_paise), 0)::integer as sales
      from public.orders
      where status = 'completed'
        and completed_at >= v_start
        and completed_at < v_end
      group by 1
    ) agg on agg.ist_date = gs::date
  ) d;

  if p_prev_from_date is not null and p_prev_to_date is not null then
    v_prev_start := (p_prev_from_date::timestamp at time zone 'Asia/Kolkata');
    v_prev_end := ((p_prev_to_date + 1)::timestamp at time zone 'Asia/Kolkata');
    select coalesce(sum(total_paise), 0)::integer
    into v_prev_sales
    from public.orders
    where status = 'completed'
      and completed_at >= v_prev_start
      and completed_at < v_prev_end;
  end if;

  return jsonb_build_object(
    'summary', jsonb_build_object(
      'totalSalesPaise', v_total_sales,
      'completedOrdersCount', v_completed_orders,
      'totalItemsSold', v_total_items,
      'averageCompletedOrderPaise', v_avg_order,
      'chaatSalesPaise', v_chaat_sales,
      'coolDrinksSalesPaise', v_drink_sales,
      'totalParcelChargePaise', v_parcel_charges,
      'cashSalesPaise', v_cash_sales,
      'phonePeSalesPaise', v_phonepe_sales,
      'cashChaatSalesPaise', v_cash_chaat_items + v_cash_parcel,
      'cashCoolDrinksSalesPaise', v_cash_drinks,
      'phonePeChaatSalesPaise', v_phonepe_chaat_items + v_phonepe_parcel,
      'phonePeCoolDrinksSalesPaise', v_phonepe_drinks
    ),
    'previousSalesPaise', v_prev_sales,
    'itemBreakdown', v_items,
    'dailyBreakdown', v_daily
  );
end;
$$;

REVOKE ALL ON FUNCTION public.get_sales_report_rpc(date, date, date, date, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_sales_report_rpc(date, date, date, date, timestamptz) TO service_role;
