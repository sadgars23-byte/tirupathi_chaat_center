-- 0015_persist_active_orders.sql
-- Keep active/pending orders across midnight into the next day until manually
-- completed or cancelled by staff.

create or replace function public.auto_cancel_expired_pending_orders_rpc(
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
begin
  return jsonb_build_object(
    'cancelledOrderCount', 0,
    'releasedDrinkLines', 0
  );
end;
$$;

revoke all on function public.auto_cancel_expired_pending_orders_rpc(timestamptz) from public, anon, authenticated;
grant execute on function public.auto_cancel_expired_pending_orders_rpc(timestamptz) to service_role;

update public.orders
set pending_deadline_at = null
where status in ('pending', 'active')
  and pending_deadline_at is not null;
