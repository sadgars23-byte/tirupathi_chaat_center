-- Fix pending-order editing: temporary tables are ON COMMIT DELETE ROWS,
-- so explicit unfiltered DELETE statements are unnecessary and rejected by
-- deployments that enforce DELETE statements to include a WHERE clause.
-- Replaces the existing function without changing its business logic.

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


REVOKE ALL ON FUNCTION public.edit_pending_order_rpc(uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.edit_pending_order_rpc(uuid, jsonb, text) TO service_role;
