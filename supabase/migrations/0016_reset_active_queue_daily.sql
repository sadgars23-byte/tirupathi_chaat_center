-- 0016_reset_active_queue_daily.sql
-- Reset active_queue_id at the start of each Asia/Kolkata day:
-- - Previous-day active/pending orders remain active with active_queue_id = NULL.
-- - Today's active/pending orders are indexed starting from 1.

create or replace function public.manage_active_queue_id_trigger()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_today_ist date := (now() at time zone 'Asia/Kolkata')::date;
  v_effective_ist date;
  v_max_id integer;
begin
  if new.status in ('pending', 'active') then
    v_effective_ist := (coalesce(new.reopened_at, new.created_at, now()) at time zone 'Asia/Kolkata')::date;

    if v_effective_ist < v_today_ist then
      new.active_queue_id := null;
    elsif tg_op = 'INSERT' or old.status not in ('pending', 'active') or new.active_queue_id is null then
      perform pg_advisory_xact_lock(hashtext('orders_active_queue_id'));

      -- Clear queue index on any active/pending orders from previous IST days
      update public.orders
      set active_queue_id = null
      where status in ('pending', 'active')
        and active_queue_id is not null
        and (coalesce(reopened_at, created_at) at time zone 'Asia/Kolkata')::date < v_today_ist;

      select coalesce(max(active_queue_id), 0)::integer
        into v_max_id
      from public.orders
      where status in ('pending', 'active')
        and id is distinct from new.id
        and (coalesce(reopened_at, created_at) at time zone 'Asia/Kolkata')::date = v_today_ist;

      new.active_queue_id := v_max_id + 1;
    end if;
  else
    new.active_queue_id := null;
  end if;
  return new;
end;
$$;

-- Clear active_queue_id on any existing previous-day active/pending orders immediately
update public.orders
set active_queue_id = null
where status in ('pending', 'active')
  and active_queue_id is not null
  and (coalesce(reopened_at, created_at) at time zone 'Asia/Kolkata')::date
      < (now() at time zone 'Asia/Kolkata')::date;
