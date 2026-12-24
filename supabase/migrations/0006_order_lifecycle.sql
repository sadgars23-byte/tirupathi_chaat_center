-- Phase 5: Complete Order Lifecycle Management (Edit, Complete, Cancel, Reopen, Midnight Auto-Cancel)
-- Target: PostgreSQL 15+ (Supabase)

-- 1. Add lifecycle timestamps & cancellation_type to orders
alter table public.orders
  add column if not exists reopened_at timestamptz;

alter table public.orders
  add column if not exists pending_deadline_at timestamptz;

alter table public.orders
  add column if not exists cancellation_type text
  check (cancellation_type in ('manual', 'automatic'));

-- Backfill pending_deadline_at for any existing pending/active orders based on IST creation date end
update public.orders
set pending_deadline_at = (
  ((date_trunc('day', created_at at time zone 'Asia/Kolkata') + interval '1 day') at time zone 'Asia/Kolkata')
)
where pending_deadline_at is null
  and status in ('pending', 'active');

create index if not exists orders_pending_deadline_idx
  on public.orders (status, pending_deadline_at)
  where status in ('pending', 'active');

create index if not exists orders_completed_at_idx
  on public.orders (completed_at desc)
  where status = 'completed';

create index if not exists orders_cancelled_at_idx
  on public.orders (cancelled_at desc)
  where status = 'cancelled';

-- Helper to compute next Asia/Kolkata midnight from a timestamptz
create or replace function public.next_ist_midnight(p_ts timestamptz)
returns timestamptz
language sql
immutable
as $$
  select (date_trunc('day', p_ts at time zone 'Asia/Kolkata') + interval '1 day') at time zone 'Asia/Kolkata';
$$;

-- Helper to serialize any order + its items as JSONB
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
    'status', v_order.status,
    'orderType', v_order.order_type,
    'paymentMethod', v_order.payment_method,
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

-- 2. Update create_pending_order_rpc to set pending_deadline_at on creation
create or replace function public.create_pending_order_rpc(
  p_items jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_existing_order record;
  v_elem jsonb;
  v_menu_item record;
  v_qty integer;
  v_line_type text;
  v_drink_totals record;
  v_stock record;
  v_new_avail integer;
  v_new_res integer;
  v_subtotal_paise integer := 0;
  v_parcel_paise integer := 0;
  v_total_paise integer := 0;
  v_has_dine_in boolean := false;
  v_has_parcel boolean := false;
  v_order_type text;
  v_ist_date text;
  v_seq integer;
  v_order_number text;
  v_order_id uuid;
  v_line record;
  v_line_parcel integer;
  v_line_subtotal integer;
  v_now timestamptz := now();
begin
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then
    raise exception 'INVALID_IDEMPOTENCY_KEY: Idempotency key is required.';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'EMPTY_ORDER: Select at least one item to create an order.';
  end if;

  select * into v_existing_order
  from public.orders
  where idempotency_key = p_idempotency_key;

  if found then
    return jsonb_build_object(
      'replayed', true,
      'order', public.get_order_json_payload(v_existing_order.id)
    );
  end if;

  create temp table if not exists _tmp_new_order_lines (
    menu_item_id uuid not null,
    order_type text not null,
    item_name text not null,
    category text not null,
    unit_price_paise integer not null,
    quantity integer not null,
    primary key (menu_item_id, order_type)
  ) on commit delete rows;
  delete from _tmp_new_order_lines;

  for v_elem in select * from jsonb_array_elements(p_items)
  loop
    v_qty := (v_elem->>'quantity')::integer;
    v_line_type := coalesce(v_elem->>'orderType', 'dine_in');

    if v_qty is null or v_qty <= 0 then
      raise exception 'INVALID_QUANTITY: Item quantity must be a positive whole number.';
    end if;

    if v_line_type not in ('dine_in', 'parcel') then
      raise exception 'INVALID_ORDER_TYPE: Item order type must be dine_in or parcel.';
    end if;

    select id, name, category, price_paise, is_active into v_menu_item
    from public.menu_items
    where id = (v_elem->>'menuItemId')::uuid;

    if not found then
      raise exception 'NOT_FOUND: Selected menu item was not found.';
    end if;

    if not v_menu_item.is_active then
      raise exception 'ITEM_INACTIVE: "%" is inactive and cannot be ordered.', v_menu_item.name;
    end if;

    if v_line_type = 'dine_in' then
      v_has_dine_in := true;
    else
      v_has_parcel := true;
    end if;

    insert into _tmp_new_order_lines (menu_item_id, order_type, item_name, category, unit_price_paise, quantity)
    values (v_menu_item.id, v_line_type, v_menu_item.name, v_menu_item.category, v_menu_item.price_paise, v_qty)
    on conflict (menu_item_id, order_type) do update
      set quantity = _tmp_new_order_lines.quantity + excluded.quantity;
  end loop;

  v_ist_date := to_char(v_now at time zone 'Asia/Kolkata', 'YYYYMMDD');
  insert into public.daily_order_sequences (business_date, last_seq)
  values (v_ist_date, 1)
  on conflict (business_date) do update
    set last_seq = public.daily_order_sequences.last_seq + 1,
        updated_at = now()
  returning last_seq into v_seq;

  v_order_number := 'ORD-' || v_ist_date || '-' || lpad(v_seq::text, 4, '0');

  for v_drink_totals in
    select menu_item_id, max(item_name) as item_name, sum(quantity)::integer as total_qty
    from _tmp_new_order_lines
    where category = 'cool_drinks'
    group by menu_item_id
    order by menu_item_id
  loop
    select * into v_stock
    from public.stock_items
    where menu_item_id = v_drink_totals.menu_item_id
    for update;

    if not found or v_stock.quantity_available < v_drink_totals.total_qty then
      raise exception 'INSUFFICIENT_STOCK: Insufficient stock for "%". Available: %, requested: %.',
        v_drink_totals.item_name, coalesce(v_stock.quantity_available, 0), v_drink_totals.total_qty;
    end if;

    v_new_avail := v_stock.quantity_available - v_drink_totals.total_qty;
    v_new_res := v_stock.quantity_reserved + v_drink_totals.total_qty;

    update public.stock_items
    set quantity_available = v_new_avail,
        quantity_reserved = v_new_res
    where menu_item_id = v_drink_totals.menu_item_id;

    insert into public.order_stock_reservations (order_number, menu_item_id, quantity, status)
    values (v_order_number, v_drink_totals.menu_item_id, v_drink_totals.total_qty, 'reserved');

    insert into public.stock_movements (
      menu_item_id, item_name_snapshot, movement_type, quantity_changed,
      previous_available, new_available, previous_reserved, new_reserved,
      previous_sold, new_sold, related_order_number, note, idempotency_key
    ) values (
      v_drink_totals.menu_item_id, v_drink_totals.item_name, 'order_reserved', -v_drink_totals.total_qty,
      v_stock.quantity_available, v_new_avail, v_stock.quantity_reserved, v_new_res,
      v_stock.quantity_sold, v_stock.quantity_sold, v_order_number,
      'Reserved on pending order creation',
      'order_create:' || p_idempotency_key || ':' || v_drink_totals.menu_item_id::text
    );
  end loop;

  select
    coalesce(sum(unit_price_paise * quantity), 0)::integer,
    coalesce(sum(case when category = 'chaat_center' and order_type = 'parcel' then 500 * quantity else 0 end), 0)::integer
  into v_subtotal_paise, v_parcel_paise
  from _tmp_new_order_lines;

  v_total_paise := v_subtotal_paise + v_parcel_paise;
  v_order_type := case
    when v_has_dine_in and v_has_parcel then 'mixed'
    when v_has_parcel then 'parcel'
    else 'dine_in'
  end;

  insert into public.orders (
    order_number, status, order_type, payment_method,
    subtotal_paise, parcel_charge_paise, total_paise, idempotency_key,
    created_at, pending_deadline_at
  ) values (
    v_order_number, 'pending', v_order_type, 'cash',
    v_subtotal_paise, v_parcel_paise, v_total_paise, p_idempotency_key,
    v_now, public.next_ist_midnight(v_now)
  )
  returning id into v_order_id;

  for v_line in select * from _tmp_new_order_lines order by item_name, order_type
  loop
    v_line_subtotal := v_line.unit_price_paise * v_line.quantity;
    v_line_parcel := case
      when v_line.category = 'chaat_center' and v_line.order_type = 'parcel' then 500 * v_line.quantity
      else 0
    end;

    insert into public.order_items (
      order_id, menu_item_id, item_name_snapshot, category_snapshot,
      unit_price_paise_snapshot, quantity, order_type, parcel_charge_paise, line_total_paise
    ) values (
      v_order_id, v_line.menu_item_id, v_line.item_name, v_line.category,
      v_line.unit_price_paise, v_line.quantity, v_line.order_type, v_line_parcel, v_line_subtotal
    );
  end loop;

  return jsonb_build_object(
    'replayed', false,
    'order', public.get_order_json_payload(v_order_id)
  );
end;
$$;

-- 3. Edit Pending Order RPC (atomic deltas on cool-drink reservations + subtotal/parcel recalculation)
create or replace function public.edit_pending_order_rpc(
  p_order_id uuid,
  p_items jsonb,
  p_idempotency_key text
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_receipt jsonb;
  v_order record;
  v_elem jsonb;
  v_menu_item record;
  v_qty integer;
  v_line_type text;
  v_old_line record;
  v_unit_price integer;
  v_item_name text;
  v_old_total_qty integer;
  v_new_total_qty integer;
  v_delta integer;
  v_drink_id uuid;
  v_stock record;
  v_new_avail integer;
  v_new_res integer;
  v_subtotal_paise integer := 0;
  v_parcel_paise integer := 0;
  v_total_paise integer := 0;
  v_has_dine_in boolean := false;
  v_has_parcel boolean := false;
  v_order_type text;
  v_line record;
  v_result jsonb;
begin
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then
    raise exception 'INVALID_IDEMPOTENCY_KEY: Idempotency key is required.';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'EMPTY_ORDER: Pending order must contain at least one item. Use Cancel Order instead.';
  end if;

  select result_json into v_receipt
  from public.stock_operation_receipts
  where idempotency_key = p_idempotency_key;

  if found then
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
    raise exception 'NOT_FOUND: Order was not found.';
  end if;

  if v_order.status not in ('pending', 'active') then
    raise exception 'INVALID_ORDER_TRANSITION: Only pending orders can be edited (current status: %).', v_order.status;
  end if;

  create temp table if not exists _tmp_old_order_items (
    menu_item_id uuid not null,
    item_name_snapshot text not null,
    category_snapshot text not null,
    unit_price_paise_snapshot integer not null,
    total_qty integer not null
  ) on commit delete rows;
  delete from _tmp_old_order_items;

  insert into _tmp_old_order_items (menu_item_id, item_name_snapshot, category_snapshot, unit_price_paise_snapshot, total_qty)
  select
    menu_item_id,
    max(item_name_snapshot),
    max(category_snapshot),
    max(unit_price_paise_snapshot),
    sum(quantity)::integer
  from public.order_items
  where order_id = p_order_id
  group by menu_item_id;

  create temp table if not exists _tmp_edit_order_lines (
    menu_item_id uuid not null,
    order_type text not null,
    item_name text not null,
    category text not null,
    unit_price_paise integer not null,
    quantity integer not null,
    primary key (menu_item_id, order_type)
  ) on commit delete rows;
  delete from _tmp_edit_order_lines;

  for v_elem in select * from jsonb_array_elements(p_items)
  loop
    v_qty := (v_elem->>'quantity')::integer;
    v_line_type := coalesce(v_elem->>'orderType', 'dine_in');

    if v_qty is null or v_qty <= 0 then
      raise exception 'INVALID_QUANTITY: Item quantity must be a positive whole number.';
    end if;

    if v_line_type not in ('dine_in', 'parcel') then
      raise exception 'INVALID_ORDER_TYPE: Item order type must be dine_in or parcel.';
    end if;

    select id, name, category, price_paise, is_active into v_menu_item
    from public.menu_items
    where id = (v_elem->>'menuItemId')::uuid;

    if not found then
      raise exception 'NOT_FOUND: Selected menu item was not found.';
    end if;

    select * into v_old_line
    from _tmp_old_order_items
    where menu_item_id = v_menu_item.id;

    -- Preserve existing line snapshot name & price if already on the order
    if found then
      v_unit_price := v_old_line.unit_price_paise_snapshot;
      v_item_name := v_old_line.item_name_snapshot;
    else
      if not v_menu_item.is_active then
        raise exception 'ITEM_INACTIVE: "%" is inactive and cannot be added to this order.', v_menu_item.name;
      end if;
      v_unit_price := v_menu_item.price_paise;
      v_item_name := v_menu_item.name;
    end if;

    if v_line_type = 'dine_in' then
      v_has_dine_in := true;
    else
      v_has_parcel := true;
    end if;

    insert into _tmp_edit_order_lines (menu_item_id, order_type, item_name, category, unit_price_paise, quantity)
    values (v_menu_item.id, v_line_type, v_item_name, v_menu_item.category, v_unit_price, v_qty)
    on conflict (menu_item_id, order_type) do update
      set quantity = _tmp_edit_order_lines.quantity + excluded.quantity;
  end loop;

  -- Check if an inactive item's quantity is being increased
  for v_line in
    select n.menu_item_id, sum(n.quantity)::integer as new_qty
    from _tmp_edit_order_lines n
    group by n.menu_item_id
  loop
    select total_qty into v_old_total_qty from _tmp_old_order_items where menu_item_id = v_line.menu_item_id;
    v_old_total_qty := coalesce(v_old_total_qty, 0);
    if v_line.new_qty > v_old_total_qty then
      select id, name, is_active into v_menu_item from public.menu_items where id = v_line.menu_item_id;
      if not v_menu_item.is_active then
        raise exception 'ITEM_INACTIVE: "%" is inactive so its quantity cannot be increased.', v_menu_item.name;
      end if;
    end if;
  end loop;

  -- Apply Cool Drink stock reservation deltas in sorted menu_item_id order
  for v_drink_id in
    select distinct id_union.menu_item_id
    from (
      select menu_item_id from _tmp_old_order_items where category_snapshot = 'cool_drinks'
      union
      select menu_item_id from _tmp_edit_order_lines where category = 'cool_drinks'
    ) id_union
    order by id_union.menu_item_id
  loop
    select total_qty into v_old_total_qty from _tmp_old_order_items where menu_item_id = v_drink_id;
    select coalesce(sum(quantity), 0)::integer into v_new_total_qty from _tmp_edit_order_lines where menu_item_id = v_drink_id;
    v_old_total_qty := coalesce(v_old_total_qty, 0);
    v_delta := v_new_total_qty - v_old_total_qty;

    if v_delta <> 0 then
      select name into v_item_name from public.menu_items where id = v_drink_id;

      select * into v_stock
      from public.stock_items
      where menu_item_id = v_drink_id
      for update;

      if v_delta > 0 then
        if not found or v_stock.quantity_available < v_delta then
          raise exception 'INSUFFICIENT_STOCK: Insufficient stock for "%". Additional needed: %, available: %.',
            v_item_name, v_delta, coalesce(v_stock.quantity_available, 0);
        end if;
        v_new_avail := v_stock.quantity_available - v_delta;
        v_new_res := v_stock.quantity_reserved + v_delta;

        update public.stock_items
        set quantity_available = v_new_avail,
            quantity_reserved = v_new_res
        where menu_item_id = v_drink_id;

        insert into public.order_stock_reservations (order_number, menu_item_id, quantity, status)
        values (v_order.order_number, v_drink_id, v_new_total_qty, 'reserved')
        on conflict (order_number, menu_item_id) do update
          set quantity = excluded.quantity,
              status = 'reserved';

        insert into public.stock_movements (
          menu_item_id, item_name_snapshot, movement_type, quantity_changed,
          previous_available, new_available, previous_reserved, new_reserved,
          previous_sold, new_sold, related_order_number, note, idempotency_key
        ) values (
          v_drink_id, v_item_name, 'order_reserved', -v_delta,
          v_stock.quantity_available, v_new_avail, v_stock.quantity_reserved, v_new_res,
          v_stock.quantity_sold, v_stock.quantity_sold, v_order.order_number,
          'Additional reservation on pending order edit',
          'order_edit:' || p_idempotency_key || ':' || v_drink_id::text
        );
      else
        -- Release excess reservation (delta < 0)
        v_new_avail := v_stock.quantity_available + (-v_delta);
        v_new_res := greatest(0, v_stock.quantity_reserved - (-v_delta));

        update public.stock_items
        set quantity_available = v_new_avail,
            quantity_reserved = v_new_res
        where menu_item_id = v_drink_id;

        if v_new_total_qty = 0 then
          update public.order_stock_reservations
          set status = 'released'
          where order_number = v_order.order_number and menu_item_id = v_drink_id;
        else
          update public.order_stock_reservations
          set quantity = v_new_total_qty,
              status = 'reserved'
          where order_number = v_order.order_number and menu_item_id = v_drink_id;
        end if;

        insert into public.stock_movements (
          menu_item_id, item_name_snapshot, movement_type, quantity_changed,
          previous_available, new_available, previous_reserved, new_reserved,
          previous_sold, new_sold, related_order_number, note, idempotency_key
        ) values (
          v_drink_id, v_item_name, 'order_released', -v_delta,
          v_stock.quantity_available, v_new_avail, v_stock.quantity_reserved, v_new_res,
          v_stock.quantity_sold, v_stock.quantity_sold, v_order.order_number,
          case when v_new_total_qty = 0 then 'Item removed on pending order edit' else 'Quantity reduced on pending order edit' end,
          'order_edit:' || p_idempotency_key || ':' || v_drink_id::text
        );
      end if;
    end if;
  end loop;

  -- Replace order_items and recalculate order totals
  delete from public.order_items where order_id = p_order_id;

  select
    coalesce(sum(unit_price_paise * quantity), 0)::integer,
    coalesce(sum(case when category = 'chaat_center' and order_type = 'parcel' then 500 * quantity else 0 end), 0)::integer
  into v_subtotal_paise, v_parcel_paise
  from _tmp_edit_order_lines;

  v_total_paise := v_subtotal_paise + v_parcel_paise;
  v_order_type := case
    when v_has_dine_in and v_has_parcel then 'mixed'
    when v_has_parcel then 'parcel'
    else 'dine_in'
  end;

  update public.orders
  set order_type = v_order_type,
      subtotal_paise = v_subtotal_paise,
      parcel_charge_paise = v_parcel_paise,
      total_paise = v_total_paise
  where id = p_order_id;

  for v_line in select * from _tmp_edit_order_lines order by item_name, order_type
  loop
    insert into public.order_items (
      order_id, menu_item_id, item_name_snapshot, category_snapshot,
      unit_price_paise_snapshot, quantity, order_type, parcel_charge_paise, line_total_paise
    ) values (
      p_order_id, v_line.menu_item_id, v_line.item_name, v_line.category,
      v_line.unit_price_paise, v_line.quantity, v_line.order_type,
      case when v_line.category = 'chaat_center' and v_line.order_type = 'parcel' then 500 * v_line.quantity else 0 end,
      v_line.unit_price_paise * v_line.quantity
    );
  end loop;

  v_result := jsonb_build_object('orderId', p_order_id, 'orderNumber', v_order.order_number);
  insert into public.stock_operation_receipts (idempotency_key, operation_type, related_order_number, result_json)
  values (p_idempotency_key, 'order_edit', v_order.order_number, v_result);

  return jsonb_build_object(
    'replayed', false,
    'order', public.get_order_json_payload(p_order_id)
  );
end;
$$;

-- 4. Complete Pending Order RPC
create or replace function public.complete_pending_order_rpc(
  p_order_id uuid,
  p_idempotency_key text
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_receipt jsonb;
  v_order record;
  v_res record;
  v_stock record;
  v_new_res integer;
  v_new_sold integer;
begin
  select result_json into v_receipt
  from public.stock_operation_receipts
  where idempotency_key = p_idempotency_key;

  if found then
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
    raise exception 'NOT_FOUND: Order was not found.';
  end if;

  if v_order.status not in ('pending', 'active') then
    raise exception 'INVALID_ORDER_TRANSITION: Order % is already % and cannot be completed.', v_order.order_number, v_order.status;
  end if;

  for v_res in
    select r.menu_item_id, r.quantity, mi.name
    from public.order_stock_reservations r
    join public.menu_items mi on mi.id = r.menu_item_id
    where r.order_number = v_order.order_number and r.status = 'reserved'
    order by r.menu_item_id
  loop
    select * into v_stock
    from public.stock_items
    where menu_item_id = v_res.menu_item_id
    for update;

    v_new_res := greatest(0, v_stock.quantity_reserved - v_res.quantity);
    v_new_sold := v_stock.quantity_sold + v_res.quantity;

    update public.stock_items
    set quantity_reserved = v_new_res,
        quantity_sold = v_new_sold
    where menu_item_id = v_res.menu_item_id;

    update public.order_stock_reservations
    set status = 'sold'
    where order_number = v_order.order_number and menu_item_id = v_res.menu_item_id;

    insert into public.stock_movements (
      menu_item_id, item_name_snapshot, movement_type, quantity_changed,
      previous_available, new_available, previous_reserved, new_reserved,
      previous_sold, new_sold, related_order_number, note, idempotency_key
    ) values (
      v_res.menu_item_id, v_res.name, 'order_sold', v_res.quantity,
      v_stock.quantity_available, v_stock.quantity_available, v_stock.quantity_reserved, v_new_res,
      v_stock.quantity_sold, v_new_sold, v_order.order_number,
      'Order completed',
      'order_complete:' || p_idempotency_key || ':' || v_res.menu_item_id::text
    );
  end loop;

  update public.orders
  set status = 'completed',
      completed_at = now()
  where id = p_order_id;

  insert into public.stock_operation_receipts (idempotency_key, operation_type, related_order_number, result_json)
  values (p_idempotency_key, 'order_complete', v_order.order_number, jsonb_build_object('orderId', p_order_id));

  return jsonb_build_object(
    'replayed', false,
    'order', public.get_order_json_payload(p_order_id)
  );
end;
$$;

-- 5. Cancel Pending Order RPC (manual or automatic)
create or replace function public.cancel_pending_order_rpc(
  p_order_id uuid,
  p_idempotency_key text,
  p_cancellation_type text default 'manual'
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_receipt jsonb;
  v_order record;
  v_res record;
  v_stock record;
  v_new_avail integer;
  v_new_res integer;
begin
  if p_cancellation_type not in ('manual', 'automatic') then
    raise exception 'INVALID_ACTION: Cancellation type must be manual or automatic.';
  end if;

  select result_json into v_receipt
  from public.stock_operation_receipts
  where idempotency_key = p_idempotency_key;

  if found then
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
    raise exception 'NOT_FOUND: Order was not found.';
  end if;

  if v_order.status not in ('pending', 'active') then
    raise exception 'INVALID_ORDER_TRANSITION: Order % is already % and cannot be cancelled.', v_order.order_number, v_order.status;
  end if;

  for v_res in
    select r.menu_item_id, r.quantity, mi.name
    from public.order_stock_reservations r
    join public.menu_items mi on mi.id = r.menu_item_id
    where r.order_number = v_order.order_number and r.status = 'reserved'
    order by r.menu_item_id
  loop
    select * into v_stock
    from public.stock_items
    where menu_item_id = v_res.menu_item_id
    for update;

    v_new_avail := v_stock.quantity_available + v_res.quantity;
    v_new_res := greatest(0, v_stock.quantity_reserved - v_res.quantity);

    update public.stock_items
    set quantity_available = v_new_avail,
        quantity_reserved = v_new_res
    where menu_item_id = v_res.menu_item_id;

    update public.order_stock_reservations
    set status = 'released'
    where order_number = v_order.order_number and menu_item_id = v_res.menu_item_id;

    insert into public.stock_movements (
      menu_item_id, item_name_snapshot, movement_type, quantity_changed,
      previous_available, new_available, previous_reserved, new_reserved,
      previous_sold, new_sold, related_order_number, note, idempotency_key
    ) values (
      v_res.menu_item_id, v_res.name, 'order_released', v_res.quantity,
      v_stock.quantity_available, v_new_avail, v_stock.quantity_reserved, v_new_res,
      v_stock.quantity_sold, v_stock.quantity_sold, v_order.order_number,
      case when p_cancellation_type = 'automatic' then 'Auto-cancelled at midnight' else 'Order cancelled' end,
      'order_cancel:' || p_idempotency_key || ':' || v_res.menu_item_id::text
    );
  end loop;

  update public.orders
  set status = 'cancelled',
      cancellation_type = p_cancellation_type,
      cancellation_reason = case when p_cancellation_type = 'automatic' then 'Auto-cancelled at midnight' else null end,
      cancelled_at = now()
  where id = p_order_id;

  insert into public.stock_operation_receipts (idempotency_key, operation_type, related_order_number, result_json)
  values (p_idempotency_key, 'order_cancel', v_order.order_number, jsonb_build_object('orderId', p_order_id));

  return jsonb_build_object(
    'replayed', false,
    'order', public.get_order_json_payload(p_order_id)
  );
end;
$$;

-- 6. Reopen Completed Order RPC (verifies available stock >= quantity, restores reservation, reverses sales, sets new midnight deadline)
create or replace function public.reopen_completed_order_rpc(
  p_order_id uuid,
  p_idempotency_key text
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_receipt jsonb;
  v_order record;
  v_res record;
  v_stock record;
  v_new_res integer;
  v_new_sold integer;
  v_now timestamptz := now();
begin
  select result_json into v_receipt
  from public.stock_operation_receipts
  where idempotency_key = p_idempotency_key;

  if found then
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
    raise exception 'NOT_FOUND: Order was not found.';
  end if;

  if v_order.status <> 'completed' then
    raise exception 'INVALID_ORDER_TRANSITION: Only completed orders can be reopened (current status: %).', v_order.status;
  end if;

  for v_res in
    select r.menu_item_id, r.quantity, mi.name
    from public.order_stock_reservations r
    join public.menu_items mi on mi.id = r.menu_item_id
    where r.order_number = v_order.order_number and r.status = 'sold'
    order by r.menu_item_id
  loop
    select * into v_stock
    from public.stock_items
    where menu_item_id = v_res.menu_item_id
    for update;

    if not found or v_stock.quantity_available < v_res.quantity then
      raise exception 'INSUFFICIENT_STOCK: Cannot reopen order % because "%" has only % unit(s) available (% required).',
        v_order.order_number, v_res.name, coalesce(v_stock.quantity_available, 0), v_res.quantity;
    end if;

    v_new_sold := greatest(0, v_stock.quantity_sold - v_res.quantity);
    v_new_res := v_stock.quantity_reserved + v_res.quantity;

    update public.stock_items
    set quantity_reserved = v_new_res,
        quantity_sold = v_new_sold
    where menu_item_id = v_res.menu_item_id;

    update public.order_stock_reservations
    set status = 'reserved'
    where order_number = v_order.order_number and menu_item_id = v_res.menu_item_id;

    insert into public.stock_movements (
      menu_item_id, item_name_snapshot, movement_type, quantity_changed,
      previous_available, new_available, previous_reserved, new_reserved,
      previous_sold, new_sold, related_order_number, note, idempotency_key
    ) values (
      v_res.menu_item_id, v_res.name, 'order_restored', v_res.quantity,
      v_stock.quantity_available, v_stock.quantity_available, v_stock.quantity_reserved, v_new_res,
      v_stock.quantity_sold, v_new_sold, v_order.order_number,
      'Completed order reopened to pending',
      'order_reopen:' || p_idempotency_key || ':' || v_res.menu_item_id::text
    );
  end loop;

  update public.orders
  set status = 'pending',
      completed_at = null,
      reopened_at = v_now,
      pending_deadline_at = public.next_ist_midnight(v_now)
  where id = p_order_id;

  insert into public.stock_operation_receipts (idempotency_key, operation_type, related_order_number, result_json)
  values (p_idempotency_key, 'order_reopen', v_order.order_number, jsonb_build_object('orderId', p_order_id));

  return jsonb_build_object(
    'replayed', false,
    'order', public.get_order_json_payload(p_order_id)
  );
end;
$$;

-- 7. Automatic Midnight Cancellation Sweep RPC (Asia/Kolkata midnight)
create or replace function public.auto_cancel_expired_pending_orders_rpc(
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_order record;
  v_cancelled_count integer := 0;
  v_released_drinks integer := 0;
  v_res record;
  v_stock record;
  v_new_avail integer;
  v_new_res integer;
  v_deadline timestamptz;
begin
  for v_order in
    select *
    from public.orders
    where status in ('pending', 'active')
      and coalesce(pending_deadline_at, public.next_ist_midnight(coalesce(reopened_at, created_at))) <= p_now
    order by created_at asc
    for update skip locked
  loop
    v_deadline := coalesce(v_order.pending_deadline_at, public.next_ist_midnight(coalesce(v_order.reopened_at, v_order.created_at)));

    for v_res in
      select r.menu_item_id, r.quantity, mi.name
      from public.order_stock_reservations r
      join public.menu_items mi on mi.id = r.menu_item_id
      where r.order_number = v_order.order_number and r.status = 'reserved'
      order by r.menu_item_id
    loop
      select * into v_stock
      from public.stock_items
      where menu_item_id = v_res.menu_item_id
      for update;

      v_new_avail := v_stock.quantity_available + v_res.quantity;
      v_new_res := greatest(0, v_stock.quantity_reserved - v_res.quantity);

      update public.stock_items
      set quantity_available = v_new_avail,
          quantity_reserved = v_new_res
      where menu_item_id = v_res.menu_item_id;

      update public.order_stock_reservations
      set status = 'released'
      where order_number = v_order.order_number and menu_item_id = v_res.menu_item_id;

      insert into public.stock_movements (
        menu_item_id, item_name_snapshot, movement_type, quantity_changed,
        previous_available, new_available, previous_reserved, new_reserved,
        previous_sold, new_sold, related_order_number, note, idempotency_key
      ) values (
        v_res.menu_item_id, v_res.name, 'order_released', v_res.quantity,
        v_stock.quantity_available, v_new_avail, v_stock.quantity_reserved, v_new_res,
        v_stock.quantity_sold, v_stock.quantity_sold, v_order.order_number,
        'Auto-cancelled at midnight',
        'midnight_cancel:' || v_order.id::text || ':' || to_char(v_deadline at time zone 'Asia/Kolkata', 'YYYYMMDDHH24MI') || ':' || v_res.menu_item_id::text
      )
      on conflict (idempotency_key) do nothing;

      v_released_drinks := v_released_drinks + 1;
    end loop;

    update public.orders
    set status = 'cancelled',
        cancellation_type = 'automatic',
        cancellation_reason = 'Auto-cancelled at midnight',
        cancelled_at = p_now
    where id = v_order.id
      and status in ('pending', 'active');

    v_cancelled_count := v_cancelled_count + 1;
  end loop;

  return jsonb_build_object(
    'cancelledOrderCount', v_cancelled_count,
    'releasedDrinkLines', v_released_drinks
  );
end;
$$;

revoke all on function public.next_ist_midnight(timestamptz) from public, anon, authenticated;
revoke all on function public.get_order_json_payload(uuid) from public, anon, authenticated;
revoke all on function public.edit_pending_order_rpc(uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.complete_pending_order_rpc(uuid, text) from public, anon, authenticated;
revoke all on function public.cancel_pending_order_rpc(uuid, text, text) from public, anon, authenticated;
revoke all on function public.reopen_completed_order_rpc(uuid, text) from public, anon, authenticated;
revoke all on function public.auto_cancel_expired_pending_orders_rpc(timestamptz) from public, anon, authenticated;

grant execute on function public.next_ist_midnight(timestamptz) to service_role;
grant execute on function public.get_order_json_payload(uuid) to service_role;
grant execute on function public.edit_pending_order_rpc(uuid, jsonb, text) to service_role;
grant execute on function public.complete_pending_order_rpc(uuid, text) to service_role;
grant execute on function public.cancel_pending_order_rpc(uuid, text, text) to service_role;
grant execute on function public.reopen_completed_order_rpc(uuid, text) to service_role;
grant execute on function public.auto_cancel_expired_pending_orders_rpc(timestamptz) to service_role;
