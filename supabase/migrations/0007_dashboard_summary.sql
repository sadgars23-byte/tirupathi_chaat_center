-- Phase 6: Dashboard Daily Sales Summary & Top-Selling Queries (Asia/Kolkata)
-- Target: PostgreSQL 15+ (Supabase)

create or replace function public.get_dashboard_summary_rpc(
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_day_start timestamptz;
  v_day_end timestamptz;
  v_thirty_days_ago timestamptz;
  v_completed_sales_paise integer := 0;
  v_completed_count integer := 0;
  v_created_today_count integer := 0;
  v_pending_count integer := 0;
  v_cancelled_today_count integer := 0;
  v_avg_order_paise integer := 0;
  v_top_today jsonb;
  v_frequent_30d jsonb;
  v_recent_active jsonb;
  v_recent_completed jsonb;
  v_recent_cancelled jsonb;
begin
  -- Ensure expired pending orders are auto-cancelled before computing dashboard snapshot
  perform public.auto_cancel_expired_pending_orders_rpc(p_now);

  v_day_start := date_trunc('day', p_now at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata';
  v_day_end := v_day_start + interval '1 day';
  v_thirty_days_ago := p_now - interval '30 days';

  select
    coalesce(sum(total_paise), 0)::integer,
    count(*)::integer
  into v_completed_sales_paise, v_completed_count
  from public.orders
  where status = 'completed'
    and completed_at >= v_day_start
    and completed_at < v_day_end;

  select count(*)::integer
  into v_created_today_count
  from public.orders
  where created_at >= v_day_start
    and created_at < v_day_end;

  select count(*)::integer
  into v_pending_count
  from public.orders
  where status in ('pending', 'active');

  select count(*)::integer
  into v_cancelled_today_count
  from public.orders
  where status = 'cancelled'
    and cancelled_at >= v_day_start
    and cancelled_at < v_day_end;

  if v_completed_count > 0 then
    v_avg_order_paise := round(v_completed_sales_paise::numeric / v_completed_count)::integer;
  end if;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  into v_top_today
  from (
    select
      oi.menu_item_id as "menuItemId",
      max(oi.item_name_snapshot) as "itemName",
      oi.category_snapshot as "category",
      sum(oi.quantity)::integer as "quantitySold",
      sum(oi.line_total_paise)::integer as "revenuePaise"
    from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where o.status = 'completed'
      and o.completed_at >= v_day_start
      and o.completed_at < v_day_end
    group by oi.menu_item_id, oi.category_snapshot
    order by sum(oi.quantity) desc, sum(oi.line_total_paise) desc, max(oi.item_name_snapshot) asc
    limit 10
  ) t;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  into v_frequent_30d
  from (
    select
      mi.id as "menuItemId",
      mi.name as "itemName",
      mi.category as "category",
      mi.is_favorite as "isFavorite",
      coalesce(sum(oi.quantity), 0)::integer as "quantitySold30d"
    from public.menu_items mi
    left join (
      public.order_items oi
      join public.orders o on o.id = oi.order_id
        and o.status = 'completed'
        and coalesce(o.completed_at, o.created_at) >= v_thirty_days_ago
        and coalesce(o.completed_at, o.created_at) <= p_now
    ) on oi.menu_item_id = mi.id
    where mi.is_active = true
    group by mi.id, mi.name, mi.category, mi.is_favorite
    having mi.is_favorite = true or coalesce(sum(oi.quantity), 0) > 0
    order by mi.is_favorite desc, coalesce(sum(oi.quantity), 0) desc, mi.name asc
    limit 10
  ) t;

  select coalesce(jsonb_agg(public.get_order_json_payload(o.id) order by o.created_at asc), '[]'::jsonb)
  into v_recent_active
  from (
    select id, created_at
    from public.orders
    where status in ('pending', 'active')
    order by created_at asc
    limit 6
  ) o;

  select coalesce(jsonb_agg(public.get_order_json_payload(o.id) order by o.completed_at desc), '[]'::jsonb)
  into v_recent_completed
  from (
    select id, completed_at
    from public.orders
    where status = 'completed'
    order by completed_at desc nulls last
    limit 6
  ) o;

  select coalesce(jsonb_agg(public.get_order_json_payload(o.id) order by o.cancelled_at desc), '[]'::jsonb)
  into v_recent_cancelled
  from (
    select id, cancelled_at
    from public.orders
    where status = 'cancelled'
    order by cancelled_at desc nulls last
    limit 6
  ) o;

  return jsonb_build_object(
    'businessDateIst', to_char(p_now at time zone 'Asia/Kolkata', 'YYYY-MM-DD'),
    'todayCompletedSalesPaise', v_completed_sales_paise,
    'totalOrdersCreatedToday', v_created_today_count,
    'completedOrdersToday', v_completed_count,
    'pendingOrdersActive', v_pending_count,
    'cancelledOrdersToday', v_cancelled_today_count,
    'averageCompletedOrderPaise', v_avg_order_paise,
    'topSellingToday', v_top_today,
    'frequentlyOrdered30d', v_frequent_30d,
    'recentActiveOrders', v_recent_active,
    'recentCompletedOrders', v_recent_completed,
    'recentCancelledOrders', v_recent_cancelled
  );
end;
$$;

revoke all on function public.get_dashboard_summary_rpc(timestamptz) from public, anon, authenticated;
grant execute on function public.get_dashboard_summary_rpc(timestamptz) to service_role;
