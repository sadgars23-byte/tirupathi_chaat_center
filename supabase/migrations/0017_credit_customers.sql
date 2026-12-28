-- Add Credit (Pay Later) customers, credit payment repayments, and order linkages.
-- Rules:
-- - orders.payment_method now allows 'cash', 'phonepe', 'credit'.
-- - Credit orders do NOT count towards sales when completed.
-- - Repayments in credit_payments DO count towards sales on the date they are actually paid (IST),
--   under their actual payment method ('cash' or 'phonepe').
-- - Partial and full payments are supported; balance = sum(completed credit orders) - sum(credit_payments).

create table if not exists public.credit_customers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  normalized_name text not null unique,
  phone text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.credit_payments (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.credit_customers(id) on update restrict on delete restrict,
  amount_paise integer not null check (amount_paise > 0),
  payment_method text not null check (payment_method in ('cash', 'phonepe')),
  note text,
  paid_at timestamptz not null default now(),
  idempotency_key text unique,
  created_at timestamptz not null default now()
);

create index if not exists credit_payments_customer_paid_idx
  on public.credit_payments (customer_id, paid_at desc);

create index if not exists credit_payments_paid_at_idx
  on public.credit_payments (paid_at desc);

alter table public.credit_customers enable row level security;
alter table public.credit_payments enable row level security;

alter table public.orders
  add column if not exists credit_customer_id uuid references public.credit_customers(id) on update restrict on delete restrict,
  add column if not exists credit_customer_name text;

create index if not exists orders_credit_customer_idx
  on public.orders (credit_customer_id, completed_at desc);

-- Relax payment_method check constraint to include 'credit'
do $$
declare
  v_constraint text;
begin
  for v_constraint in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'public'
      and rel.relname = 'orders'
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%payment_method%'
  loop
    execute format('alter table public.orders drop constraint %I', v_constraint);
  end loop;
end $$;

alter table public.orders
  add constraint orders_payment_method_check
  check (payment_method in ('cash', 'phonepe', 'credit'));

-- Ensure get_order_json_payload includes activeQueueId and credit customer fields
create or replace function public.get_order_json_payload(p_order_id uuid)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_order record;
  v_items jsonb;
begin
  select * into v_order from public.orders where id = p_order_id;
  if not found then
    return null;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', oi.id,
    'orderId', oi.order_id,
    'menuItemId', oi.menu_item_id,
    'itemNameSnapshot', oi.item_name_snapshot,
    'categorySnapshot', oi.category_snapshot,
    'unitPricePaiseSnapshot', oi.unit_price_paise_snapshot,
    'quantity', oi.quantity,
    'orderType', oi.order_type,
    'parcelChargePaise', oi.parcel_charge_paise,
    'lineTotalPaise', oi.line_total_paise,
    'createdAt', oi.created_at
  ) order by oi.created_at, oi.id), '[]'::jsonb)
  into v_items
  from public.order_items oi
  where oi.order_id = v_order.id;

  return jsonb_build_object(
    'id', v_order.id,
    'orderNumber', v_order.order_number,
    'activeQueueId', v_order.active_queue_id,
    'status', v_order.status,
    'orderType', v_order.order_type,
    'paymentMethod', v_order.payment_method,
    'creditCustomerId', v_order.credit_customer_id,
    'creditCustomerName', v_order.credit_customer_name,
    'subtotalPaise', v_order.subtotal_paise,
    'parcelChargePaise', v_order.parcel_charge_paise,
    'totalPaise', v_order.total_paise,
    'cancellationType', v_order.cancellation_type,
    'createdAt', v_order.created_at,
    'completedAt', v_order.completed_at,
    'cancelledAt', v_order.cancelled_at,
    'reopenedAt', v_order.reopened_at,
    'pendingDeadlineAt', v_order.pending_deadline_at,
    'items', v_items
  );
end;
$$;

revoke all on function public.get_order_json_payload(uuid) from public, anon, authenticated;
grant execute on function public.get_order_json_payload(uuid) to service_role;

-- Update complete_pending_order_rpc to support credit customers
drop function if exists public.complete_pending_order_rpc(uuid, text, text);
create or replace function public.complete_pending_order_rpc(
  p_order_id uuid,
  p_idempotency_key text,
  p_payment_method text default 'cash',
  p_credit_customer_id uuid default null,
  p_new_customer_name text default null,
  p_new_customer_phone text default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_existing jsonb;
  v_order public.orders%rowtype;
  v_now timestamptz := now();
  v_res record;
  v_stock public.stock_items%rowtype;
  v_new_reserved integer;
  v_new_sold integer;
  v_method text := coalesce(nullif(trim(p_payment_method), ''), 'cash');
  v_customer_id uuid := null;
  v_customer_name text := null;
  v_clean_name text;
  v_norm_name text;
begin
  if v_method not in ('cash', 'phonepe', 'credit') then
    raise exception 'Payment method must be cash, phonepe, or credit.';
  end if;

  select result_json into v_existing
  from public.stock_operation_receipts
  where idempotency_key = p_idempotency_key;

  if v_existing is not null then
    return jsonb_build_object(
      'replayed', true,
      'order', public.get_order_json_payload(p_order_id)
    );
  end if;

  select * into v_order
  from public.orders
  where id = p_order_id
  for update;

  if not found then
    raise exception 'Order not found.';
  end if;

  if v_order.status not in ('pending', 'active') then
    raise exception 'Order % is already % and cannot be completed.', v_order.order_number, v_order.status;
  end if;

  if v_method = 'credit' then
    if p_credit_customer_id is not null then
      select id, name into v_customer_id, v_customer_name
      from public.credit_customers
      where id = p_credit_customer_id
      for update;
      if not found then
        raise exception 'Selected credit person was not found.';
      end if;
      update public.credit_customers set updated_at = v_now where id = v_customer_id;
    elsif p_new_customer_name is not null and trim(p_new_customer_name) <> '' then
      v_clean_name := regexp_replace(trim(p_new_customer_name), '\s+', ' ', 'g');
      v_norm_name := lower(v_clean_name);
      if exists (select 1 from public.credit_customers where normalized_name = v_norm_name) then
        raise exception 'A person named "%" already exists. Select them under Existing Person.', v_clean_name;
      end if;
      insert into public.credit_customers (name, normalized_name, phone, created_at, updated_at)
      values (v_clean_name, v_norm_name, nullif(trim(coalesce(p_new_customer_phone, '')), ''), v_now, v_now)
      returning id, name into v_customer_id, v_customer_name;
    else
      raise exception 'Select an existing person or enter a new person name for Credit orders.';
    end if;
  end if;

  for v_res in
    select r.menu_item_id, r.quantity, m.name
    from public.order_stock_reservations r
    join public.menu_items m on m.id = r.menu_item_id
    where r.order_number = v_order.order_number
      and r.status = 'reserved'
    order by r.menu_item_id asc
  loop
    select * into v_stock
    from public.stock_items
    where menu_item_id = v_res.menu_item_id
    for update;

    v_new_reserved := greatest(0, v_stock.quantity_reserved - v_res.quantity);
    v_new_sold := v_stock.quantity_sold + v_res.quantity;

    update public.stock_items
    set quantity_reserved = v_new_reserved,
        quantity_sold = v_new_sold,
        updated_at = v_now
    where menu_item_id = v_res.menu_item_id;

    update public.order_stock_reservations
    set status = 'sold', updated_at = v_now
    where order_number = v_order.order_number
      and menu_item_id = v_res.menu_item_id;

    insert into public.stock_movements (
      menu_item_id, item_name_snapshot, movement_type, quantity_changed,
      previous_available, new_available, previous_reserved, new_reserved,
      previous_sold, new_sold, related_order_number, note, idempotency_key, created_at
    ) values (
      v_res.menu_item_id, v_res.name, 'order_sold', v_res.quantity,
      v_stock.quantity_available, v_stock.quantity_available,
      v_stock.quantity_reserved, v_new_reserved,
      v_stock.quantity_sold, v_new_sold,
      v_order.order_number, 'Order completed',
      'order_complete:' || p_idempotency_key || ':' || v_res.menu_item_id,
      v_now
    );
  end loop;

  update public.orders
  set status = 'completed',
      active_queue_id = null,
      completed_at = v_now,
      updated_at = v_now,
      payment_method = v_method,
      credit_customer_id = v_customer_id,
      credit_customer_name = v_customer_name
  where id = p_order_id;

  insert into public.stock_operation_receipts (
    idempotency_key, operation_type, related_order_number, result_json, created_at
  ) values (
    p_idempotency_key, 'order_complete', v_order.order_number,
    jsonb_build_object('orderId', p_order_id), v_now
  );

  return jsonb_build_object(
    'replayed', false,
    'order', public.get_order_json_payload(p_order_id)
  );
end;
$$;

revoke all on function public.complete_pending_order_rpc(uuid, text, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.complete_pending_order_rpc(uuid, text, text, uuid, text, text) to service_role;

-- Update get_sales_report_rpc to exclude credit orders and include credit_payments on paid_at date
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
  v_paid_orders integer := 0;
  v_parcel_charges integer := 0;
  v_cash_sales integer := 0;
  v_phonepe_sales integer := 0;
  v_cash_parcel integer := 0;
  v_phonepe_parcel integer := 0;
  v_cash_chaat_items integer := 0;
  v_cash_drinks integer := 0;
  v_phonepe_chaat_items integer := 0;
  v_phonepe_drinks integer := 0;
  v_credit_collected integer := 0;
  v_credit_cash integer := 0;
  v_credit_phonepe integer := 0;
  v_total_items integer := 0;
  v_chaat_sales integer := 0;
  v_drink_sales integer := 0;
  v_avg_order integer := 0;
  v_prev_sales integer := 0;
  v_prev_credit integer := 0;
  v_items jsonb;
  v_daily jsonb;
begin
  v_start := (p_from_date::timestamp at time zone 'Asia/Kolkata');
  v_end := ((p_to_date + 1)::timestamp at time zone 'Asia/Kolkata');

  select
    coalesce(sum(case when payment_method <> 'credit' then total_paise else 0 end), 0)::integer,
    count(*)::integer,
    coalesce(sum(case when payment_method <> 'credit' then 1 else 0 end), 0)::integer,
    coalesce(sum(case when payment_method <> 'credit' then parcel_charge_paise else 0 end), 0)::integer,
    coalesce(sum(case when payment_method = 'cash' then total_paise else 0 end), 0)::integer,
    coalesce(sum(case when payment_method = 'phonepe' then total_paise else 0 end), 0)::integer,
    coalesce(sum(case when payment_method = 'cash' then parcel_charge_paise else 0 end), 0)::integer,
    coalesce(sum(case when payment_method = 'phonepe' then parcel_charge_paise else 0 end), 0)::integer
  into
    v_total_sales,
    v_completed_orders,
    v_paid_orders,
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
    coalesce(sum(amount_paise), 0)::integer,
    coalesce(sum(case when payment_method = 'cash' then amount_paise else 0 end), 0)::integer,
    coalesce(sum(case when payment_method = 'phonepe' then amount_paise else 0 end), 0)::integer
  into
    v_credit_collected,
    v_credit_cash,
    v_credit_phonepe
  from public.credit_payments
  where paid_at >= v_start
    and paid_at < v_end;

  select
    coalesce(sum(oi.quantity), 0)::integer,
    coalesce(sum(case when o.payment_method <> 'credit' and oi.category_snapshot = 'chaat_center' then oi.line_total_paise else 0 end), 0)::integer,
    coalesce(sum(case when o.payment_method <> 'credit' and oi.category_snapshot = 'cool_drinks' then oi.line_total_paise else 0 end), 0)::integer,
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

  if v_paid_orders > 0 then
    v_avg_order := round(v_total_sales::numeric / v_paid_orders)::integer;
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
      (coalesce(agg.sales, 0) + coalesce(cp.collected, 0))::integer as "totalSalesPaise"
    from generate_series(p_from_date::timestamp, p_to_date::timestamp, interval '1 day') as gs
    left join (
      select
        (completed_at at time zone 'Asia/Kolkata')::date as ist_date,
        count(*)::integer as cnt,
        coalesce(sum(case when payment_method <> 'credit' then total_paise else 0 end), 0)::integer as sales
      from public.orders
      where status = 'completed'
        and completed_at >= v_start
        and completed_at < v_end
      group by 1
    ) agg on agg.ist_date = gs::date
    left join (
      select
        (paid_at at time zone 'Asia/Kolkata')::date as ist_date,
        coalesce(sum(amount_paise), 0)::integer as collected
      from public.credit_payments
      where paid_at >= v_start
        and paid_at < v_end
      group by 1
    ) cp on cp.ist_date = gs::date
  ) d;

  if p_prev_from_date is not null and p_prev_to_date is not null then
    v_prev_start := (p_prev_from_date::timestamp at time zone 'Asia/Kolkata');
    v_prev_end := ((p_prev_to_date + 1)::timestamp at time zone 'Asia/Kolkata');
    select coalesce(sum(case when payment_method <> 'credit' then total_paise else 0 end), 0)::integer
    into v_prev_sales
    from public.orders
    where status = 'completed'
      and completed_at >= v_prev_start
      and completed_at < v_prev_end;

    select coalesce(sum(amount_paise), 0)::integer
    into v_prev_credit
    from public.credit_payments
    where paid_at >= v_prev_start
      and paid_at < v_prev_end;
  end if;

  return jsonb_build_object(
    'summary', jsonb_build_object(
      'totalSalesPaise', v_total_sales + v_credit_collected,
      'completedOrdersCount', v_completed_orders,
      'totalItemsSold', v_total_items,
      'averageCompletedOrderPaise', v_avg_order,
      'chaatSalesPaise', v_chaat_sales,
      'coolDrinksSalesPaise', v_drink_sales,
      'totalParcelChargePaise', v_parcel_charges,
      'cashSalesPaise', v_cash_sales + v_credit_cash,
      'phonePeSalesPaise', v_phonepe_sales + v_credit_phonepe,
      'cashChaatSalesPaise', v_cash_chaat_items + v_cash_parcel,
      'cashCoolDrinksSalesPaise', v_cash_drinks,
      'phonePeChaatSalesPaise', v_phonepe_chaat_items + v_phonepe_parcel,
      'phonePeCoolDrinksSalesPaise', v_phonepe_drinks,
      'creditCollectedPaise', v_credit_collected
    ),
    'previousSalesPaise', v_prev_sales + v_prev_credit,
    'itemBreakdown', v_items,
    'dailyBreakdown', v_daily
  );
end;
$$;

revoke all on function public.get_sales_report_rpc(date, date, date, date, timestamptz) from public, anon, authenticated;
grant execute on function public.get_sales_report_rpc(date, date, date, date, timestamptz) to service_role;
