-- Fix pending-order creation on deployments that reject unfiltered DELETE statements.
-- The temp table is ON COMMIT DELETE ROWS, so it is empty at the start of each RPC transaction.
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

REVOKE ALL ON FUNCTION public.create_pending_order_rpc(jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_pending_order_rpc(jsonb, text) TO service_role;
