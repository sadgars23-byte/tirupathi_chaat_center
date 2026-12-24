-- Phase 8: Sales Reports, Monthly Sales Calendar & Searchable Order History
-- Target: PostgreSQL 15+ (Supabase)

create index if not exists orders_created_at_desc_idx
  on public.orders (created_at desc, order_number desc);

-- 1. Sales Report Aggregation RPC (Completed orders only, Asia/Kolkata completion date bounds)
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
    coalesce(sum(parcel_charge_paise), 0)::integer
  into v_total_sales, v_completed_orders, v_parcel_charges
  from public.orders
  where status = 'completed'
    and completed_at >= v_start
    and completed_at < v_end;

  select
    coalesce(sum(oi.quantity), 0)::integer,
    coalesce(sum(case when oi.category_snapshot = 'chaat_center' then oi.line_total_paise else 0 end), 0)::integer,
    coalesce(sum(case when oi.category_snapshot = 'cool_drinks' then oi.line_total_paise else 0 end), 0)::integer
  into v_total_items, v_chaat_sales, v_drink_sales
  from public.order_items oi
  join public.orders o on o.id = oi.order_id
  where o.status = 'completed'
    and o.completed_at >= v_start
    and o.completed_at < v_end;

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
      'totalParcelChargePaise', v_parcel_charges
    ),
    'previousSalesPaise', v_prev_sales,
    'itemBreakdown', v_items,
    'dailyBreakdown', v_daily
  );
end;
$$;

-- 2. Monthly Sales Calendar RPC (Zero-filled daily totals in Asia/Kolkata)
create or replace function public.get_sales_calendar_rpc(
  p_month_start date,
  p_month_end date,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_start timestamptz;
  v_end timestamptz;
  v_days jsonb;
  v_total_orders integer := 0;
  v_total_sales integer := 0;
begin
  perform public.auto_cancel_expired_pending_orders_rpc(p_now);

  v_start := (p_month_start::timestamp at time zone 'Asia/Kolkata');
  v_end := ((p_month_end + 1)::timestamp at time zone 'Asia/Kolkata');

  select
    count(*)::integer,
    coalesce(sum(total_paise), 0)::integer
  into v_total_orders, v_total_sales
  from public.orders
  where status = 'completed'
    and completed_at >= v_start
    and completed_at < v_end;

  select coalesce(jsonb_agg(row_to_json(d) order by d."dateIst" asc), '[]'::jsonb)
  into v_days
  from (
    select
      to_char(gs::date, 'YYYY-MM-DD') as "dateIst",
      coalesce(agg.cnt, 0)::integer as "completedOrdersCount",
      coalesce(agg.sales, 0)::integer as "totalSalesPaise"
    from generate_series(p_month_start::timestamp, p_month_end::timestamp, interval '1 day') as gs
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

  return jsonb_build_object(
    'totalCompletedOrders', v_total_orders,
    'totalSalesPaise', v_total_sales,
    'days', v_days
  );
end;
$$;

-- 3. Searchable Complete Order History RPC (Pagination + Counts)
create or replace function public.search_order_history_rpc(
  p_order_number text default null,
  p_status text default 'all',
  p_from_date date default null,
  p_to_date date default null,
  p_page integer default 1,
  p_page_size integer default 25
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_search text := replace(replace(replace(coalesce(nullif(trim(p_order_number), ''), ''), '\', '\\'), '%', '\%'), '_', '\_');
  v_status text := coalesce(nullif(trim(p_status), ''), 'all');
  v_start timestamptz := case when p_from_date is not null then (p_from_date::timestamp at time zone 'Asia/Kolkata') else null end;
  v_end timestamptz := case when p_to_date is not null then ((p_to_date + 1)::timestamp at time zone 'Asia/Kolkata') else null end;
  v_page integer := greatest(1, coalesce(p_page, 1));
  v_page_size integer := greatest(1, least(5000, coalesce(p_page_size, 25)));
  v_offset integer := (v_page - 1) * v_page_size;
  v_all integer := 0;
  v_pending integer := 0;
  v_completed integer := 0;
  v_cancelled integer := 0;
  v_completed_sales integer := 0;
  v_orders jsonb;
begin
  perform public.auto_cancel_expired_pending_orders_rpc(now());

  select
    count(*)::integer,
    count(*) filter (where status in ('pending', 'active'))::integer,
    count(*) filter (where status = 'completed')::integer,
    count(*) filter (where status = 'cancelled')::integer,
    coalesce(sum(total_paise) filter (where status = 'completed'), 0)::integer
  into v_all, v_pending, v_completed, v_cancelled, v_completed_sales
  from public.orders o
  where (v_search = '' or upper(o.order_number) like '%' || upper(v_search) || '%' escape '\')
    and (
      v_status = 'all'
      or (v_status = 'pending' and o.status in ('pending', 'active'))
      or o.status = v_status
    )
    and (v_start is null or o.created_at >= v_start)
    and (v_end is null or o.created_at < v_end);

  select coalesce(jsonb_agg(public.get_order_json_payload(sub.id) order by sub.created_at desc, sub.order_number desc), '[]'::jsonb)
  into v_orders
  from (
    select o.id, o.created_at, o.order_number
    from public.orders o
    where (v_search = '' or upper(o.order_number) like '%' || upper(v_search) || '%' escape '\')
      and (
        v_status = 'all'
        or (v_status = 'pending' and o.status in ('pending', 'active'))
        or o.status = v_status
      )
      and (v_start is null or o.created_at >= v_start)
      and (v_end is null or o.created_at < v_end)
    order by o.created_at desc, o.order_number desc
    limit v_page_size offset v_offset
  ) sub;

  return jsonb_build_object(
    'orders', v_orders,
    'totalCount', v_all,
    'page', v_page,
    'pageSize', v_page_size,
    'totalPages', greatest(1, ceil(v_all::numeric / v_page_size)::integer),
    'summary', jsonb_build_object(
      'all', v_all,
      'pending', v_pending,
      'completed', v_completed,
      'cancelled', v_cancelled,
      'completedSalesPaise', v_completed_sales
    )
  );
end;
$$;

revoke all on function public.get_sales_report_rpc(date, date, date, date, timestamptz) from public, anon, authenticated;
revoke all on function public.get_sales_calendar_rpc(date, date, timestamptz) from public, anon, authenticated;
revoke all on function public.search_order_history_rpc(text, text, date, date, integer, integer) from public, anon, authenticated;

grant execute on function public.get_sales_report_rpc(date, date, date, date, timestamptz) to service_role;
grant execute on function public.get_sales_calendar_rpc(date, date, timestamptz) to service_role;
grant execute on function public.search_order_history_rpc(text, text, date, date, integer, integer) to service_role;
