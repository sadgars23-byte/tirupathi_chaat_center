-- Add two editable contact phone numbers to operational_settings
alter table public.operational_settings
  add column if not exists contact_phone_1 text not null default '',
  add column if not exists contact_phone_2 text not null default '';

-- Purge old (before today IST) non-credit completed orders and cancelled orders.
-- Active/pending orders are kept, and credit orders are kept so customer balances remain accurate.
do $$
declare
  v_today_start timestamptz := (
    ((now() at time zone 'Asia/Kolkata')::date)::timestamp at time zone 'Asia/Kolkata'
  );
begin
  delete from public.order_items
  where order_id in (
    select id from public.orders
    where (
      status = 'cancelled'
      and coalesce(cancelled_at, updated_at) < v_today_start
    ) or (
      status = 'completed'
      and payment_method <> 'credit'
      and coalesce(completed_at, updated_at) < v_today_start
    )
  );

  delete from public.orders
  where (
    status = 'cancelled'
    and coalesce(cancelled_at, updated_at) < v_today_start
  ) or (
    status = 'completed'
    and payment_method <> 'credit'
    and coalesce(completed_at, updated_at) < v_today_start
  );
end $$;
