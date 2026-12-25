-- Remove cancelled orders from database to save storage.
-- 1. Purge all currently stored cancelled orders (and their order_items).
-- 2. Update cancel_pending_order_rpc to release stock reservations, capture a JSON
--    snapshot for the response/receipt, and immediately delete the order_items and orders rows.

delete from public.order_items
where order_id in (select id from public.orders where status = 'cancelled');

delete from public.orders
where status = 'cancelled';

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
  v_snapshot jsonb;
  v_now timestamptz := now();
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
      'order', coalesce(v_receipt->'order', public.get_order_json_payload(p_order_id))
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

  -- Build response snapshot before permanently removing the cancelled order row.
  v_snapshot := public.get_order_json_payload(p_order_id) || jsonb_build_object(
    'status', 'cancelled',
    'activeQueueId', null,
    'cancellationType', p_cancellation_type,
    'cancelledAt', v_now
  );

  delete from public.order_items where order_id = p_order_id;
  delete from public.orders where id = p_order_id;

  insert into public.stock_operation_receipts (idempotency_key, operation_type, related_order_number, result_json)
  values (
    p_idempotency_key,
    'order_cancel',
    v_order.order_number,
    jsonb_build_object('orderId', p_order_id, 'order', v_snapshot)
  );

  return jsonb_build_object(
    'replayed', false,
    'order', v_snapshot
  );
end;
$$;

revoke all on function public.cancel_pending_order_rpc(uuid, text, text) from public, anon, authenticated;
grant execute on function public.cancel_pending_order_rpc(uuid, text, text) to service_role;
