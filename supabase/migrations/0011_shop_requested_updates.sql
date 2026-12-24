-- Shop requested billing and payment updates. Existing order history is preserved.
DROP FUNCTION IF EXISTS public.complete_pending_order_rpc(uuid, text);
alter table public.orders drop constraint if exists orders_payment_method_check;
alter table public.orders add constraint orders_payment_method_check check (payment_method in ('cash','phonepe'));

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
-- No DELETE is needed: this temporary table is declared ON COMMIT DELETE ROWS.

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
    coalesce(sum(case when category = 'chaat_center' and order_type = 'parcel' then (case when lower(item_name) like '%dahi puri%' then 1000 else 500 end) * quantity else 0 end), 0)::integer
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
      when v_line.category = 'chaat_center' and v_line.order_type = 'parcel' then (case when lower(v_line.item_name) like '%dahi puri%' then 1000 else 500 end) * v_line.quantity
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
    coalesce(sum(case when category = 'chaat_center' and order_type = 'parcel' then (case when lower(item_name) like '%dahi puri%' then 1000 else 500 end) * quantity else 0 end), 0)::integer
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
      case when v_line.category = 'chaat_center' and v_line.order_type = 'parcel' then (case when lower(v_line.item_name) like '%dahi puri%' then 1000 else 500 end) * v_line.quantity else 0 end,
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

create or replace function public.complete_pending_order_rpc(
  p_order_id uuid,
  p_idempotency_key text,
  p_payment_method text default 'cash'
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
  if p_payment_method not in ('cash', 'phonepe') then
    raise exception 'INVALID_PAYMENT_METHOD: Payment method must be cash or phonepe.';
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
      payment_method = p_payment_method,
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

  v_chaat_sales := v_chaat_sales + v_parcel_charges;

  select coalesce(sum(case when payment_method = 'cash' then total_paise else 0 end),0)::integer,
         coalesce(sum(case when payment_method = 'phonepe' then total_paise else 0 end),0)::integer
  into v_cash_sales, v_phonepe_sales
  from public.orders where status = 'completed' and completed_at >= v_start and completed_at < v_end;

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
      'phonePeSalesPaise', v_phonepe_sales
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

REVOKE ALL ON FUNCTION public.complete_pending_order_rpc(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_pending_order_rpc(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.create_pending_order_rpc(jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_pending_order_rpc(jsonb, text) TO service_role;
REVOKE ALL ON FUNCTION public.edit_pending_order_rpc(uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.edit_pending_order_rpc(uuid, jsonb, text) TO service_role;

REVOKE ALL ON FUNCTION public.get_sales_report_rpc(date, date, date, date, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_sales_report_rpc(date, date, date, date, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.get_sales_calendar_rpc(date, date, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_sales_calendar_rpc(date, date, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.search_order_history_rpc(text, text, date, date, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.search_order_history_rpc(text, text, date, date, integer, integer) TO service_role;
