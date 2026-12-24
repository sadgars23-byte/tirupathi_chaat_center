-- Phase 3: Cool Drinks Stock Management Schema, History, Reservations, and Atomic RPCs
-- Target: PostgreSQL 15+ (Supabase)

-- 1. Upgrade stock_items for Cool Drinks tracking (no low-stock threshold/alerts)
alter table public.stock_items
  drop column if exists low_stock_threshold;

alter table public.stock_items
  add column if not exists quantity_reserved integer not null default 0 check (quantity_reserved >= 0);

alter table public.stock_items
  add column if not exists quantity_sold integer not null default 0 check (quantity_sold >= 0);

-- Ensure every existing Cool Drink has a stock_items row initialized at 0
insert into public.stock_items (menu_item_id, quantity_available, quantity_reserved, quantity_sold)
select id, 0, 0, 0
from public.menu_items
where category = 'cool_drinks'
on conflict (menu_item_id) do nothing;

-- 2. Permanent Stock Movement History (append-only, never deleted)
create table if not exists public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  menu_item_id uuid not null references public.menu_items(id) on update restrict on delete restrict,
  item_name_snapshot text not null,
  movement_type text not null check (
    movement_type in (
      'initial_stock',
      'received_stock',
      'stock_correction',
      'order_reserved',
      'order_released',
      'order_sold',
      'order_restored'
    )
  ),
  quantity_changed integer not null,
  previous_available integer not null check (previous_available >= 0),
  new_available integer not null check (new_available >= 0),
  previous_reserved integer not null default 0 check (previous_reserved >= 0),
  new_reserved integer not null default 0 check (new_reserved >= 0),
  previous_sold integer not null default 0 check (previous_sold >= 0),
  new_sold integer not null default 0 check (new_sold >= 0),
  related_order_number text,
  note text,
  idempotency_key text unique,
  created_at timestamptz not null default now()
);

create index if not exists stock_movements_item_created_idx
  on public.stock_movements (menu_item_id, created_at desc);

create index if not exists stock_movements_type_created_idx
  on public.stock_movements (movement_type, created_at desc);

create index if not exists stock_movements_created_idx
  on public.stock_movements (created_at desc);

create index if not exists stock_movements_order_number_idx
  on public.stock_movements (related_order_number)
  where related_order_number is not null;

-- Seed initial_stock ledger rows once per Cool Drink
insert into public.stock_movements (
  menu_item_id,
  item_name_snapshot,
  movement_type,
  quantity_changed,
  previous_available,
  new_available,
  previous_reserved,
  new_reserved,
  previous_sold,
  new_sold,
  note,
  idempotency_key
)
select
  mi.id,
  mi.name,
  'initial_stock',
  si.quantity_available,
  0,
  si.quantity_available,
  0,
  si.quantity_reserved,
  0,
  si.quantity_sold,
  'Initial stock ledger entry',
  'initial_stock:' || mi.id::text
from public.menu_items mi
join public.stock_items si on si.menu_item_id = mi.id
where mi.category = 'cool_drinks'
on conflict (idempotency_key) do nothing;

-- 3. Order Stock Reservations (tracks active/released/sold state per order & drink)
create table if not exists public.order_stock_reservations (
  order_number text not null,
  menu_item_id uuid not null references public.menu_items(id) on update restrict on delete restrict,
  quantity integer not null check (quantity > 0),
  status text not null check (status in ('reserved', 'released', 'sold')),
  updated_at timestamptz not null default now(),
  primary key (order_number, menu_item_id)
);

create index if not exists order_stock_reservations_item_idx
  on public.order_stock_reservations (menu_item_id);

create index if not exists order_stock_reservations_status_idx
  on public.order_stock_reservations (status, updated_at);

drop trigger if exists trg_order_stock_reservations_updated_at on public.order_stock_reservations;
create trigger trg_order_stock_reservations_updated_at
  before update on public.order_stock_reservations
  for each row execute function public.set_updated_at();

-- 4. Idempotency Receipts for Stock Operations (prevents duplicate mutations on retry)
create table if not exists public.stock_operation_receipts (
  idempotency_key text primary key,
  operation_type text not null,
  related_order_number text,
  result_json jsonb not null,
  created_at timestamptz not null default now()
);

-- 5. RLS & Least Privilege Hardening
alter table public.stock_movements enable row level security;
alter table public.order_stock_reservations enable row level security;
alter table public.stock_operation_receipts enable row level security;

revoke all on table public.stock_movements from anon, authenticated;
revoke all on table public.order_stock_reservations from anon, authenticated;
revoke all on table public.stock_operation_receipts from anon, authenticated;

-- 6. Atomic Transactional RPCs for Supabase (called strictly by server via service_role)

create or replace function public.stock_receive_rpc(
  p_menu_item_id uuid,
  p_quantity_added integer,
  p_idempotency_key text,
  p_note text default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_receipt jsonb;
  v_item record;
  v_stock record;
  v_new_avail integer;
  v_movement_id uuid;
  v_result jsonb;
begin
  if p_quantity_added is null or p_quantity_added <= 0 then
    raise exception 'INVALID_QUANTITY: Received stock quantity must be a positive whole number.';
  end if;

  -- Check idempotency key inside transaction (lock receipt key if concurrent retry)
  select result_json into v_receipt
  from public.stock_operation_receipts
  where idempotency_key = p_idempotency_key;

  if found then
    return v_receipt || jsonb_build_object('replayed', true);
  end if;

  select id, name, category into v_item
  from public.menu_items
  where id = p_menu_item_id;

  if not found then
    raise exception 'NOT_FOUND: Menu item does not exist.';
  end if;

  if v_item.category <> 'cool_drinks' then
    raise exception 'NON_DRINK_ITEM: Stock tracking is enabled only for Cool Drinks.';
  end if;

  insert into public.stock_items (menu_item_id, quantity_available, quantity_reserved, quantity_sold)
  values (p_menu_item_id, 0, 0, 0)
  on conflict (menu_item_id) do nothing;

  select * into v_stock
  from public.stock_items
  where menu_item_id = p_menu_item_id
  for update;

  v_new_avail := v_stock.quantity_available + p_quantity_added;

  update public.stock_items
  set quantity_available = v_new_avail
  where menu_item_id = p_menu_item_id;

  insert into public.stock_movements (
    menu_item_id,
    item_name_snapshot,
    movement_type,
    quantity_changed,
    previous_available,
    new_available,
    previous_reserved,
    new_reserved,
    previous_sold,
    new_sold,
    note,
    idempotency_key
  ) values (
    p_menu_item_id,
    v_item.name,
    'received_stock',
    p_quantity_added,
    v_stock.quantity_available,
    v_new_avail,
    v_stock.quantity_reserved,
    v_stock.quantity_reserved,
    v_stock.quantity_sold,
    v_stock.quantity_sold,
    nullif(btrim(coalesce(p_note, '')), ''),
    p_idempotency_key
  )
  returning id into v_movement_id;

  v_result := jsonb_build_object(
    'replayed', false,
    'menuItemId', p_menu_item_id,
    'quantityAvailable', v_new_avail,
    'quantityReserved', v_stock.quantity_reserved,
    'quantitySold', v_stock.quantity_sold,
    'movementId', v_movement_id
  );

  insert into public.stock_operation_receipts (idempotency_key, operation_type, result_json)
  values (p_idempotency_key, 'received_stock', v_result);

  return v_result;
end;
$$;

create or replace function public.stock_correct_rpc(
  p_menu_item_id uuid,
  p_corrected_available integer,
  p_idempotency_key text,
  p_note text default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_receipt jsonb;
  v_item record;
  v_stock record;
  v_diff integer;
  v_movement_id uuid;
  v_result jsonb;
begin
  if p_corrected_available is null or p_corrected_available < 0 then
    raise exception 'INVALID_QUANTITY: Corrected available stock cannot be negative.';
  end if;

  select result_json into v_receipt
  from public.stock_operation_receipts
  where idempotency_key = p_idempotency_key;

  if found then
    return v_receipt || jsonb_build_object('replayed', true);
  end if;

  select id, name, category into v_item
  from public.menu_items
  where id = p_menu_item_id;

  if not found then
    raise exception 'NOT_FOUND: Menu item does not exist.';
  end if;

  if v_item.category <> 'cool_drinks' then
    raise exception 'NON_DRINK_ITEM: Stock tracking is enabled only for Cool Drinks.';
  end if;

  insert into public.stock_items (menu_item_id, quantity_available, quantity_reserved, quantity_sold)
  values (p_menu_item_id, 0, 0, 0)
  on conflict (menu_item_id) do nothing;

  select * into v_stock
  from public.stock_items
  where menu_item_id = p_menu_item_id
  for update;

  v_diff := p_corrected_available - v_stock.quantity_available;
  if v_diff = 0 then
    raise exception 'NO_STOCK_CHANGE: Corrected quantity equals the current available quantity.';
  end if;

  -- Preserves quantity_reserved and quantity_sold untouched
  update public.stock_items
  set quantity_available = p_corrected_available
  where menu_item_id = p_menu_item_id;

  insert into public.stock_movements (
    menu_item_id,
    item_name_snapshot,
    movement_type,
    quantity_changed,
    previous_available,
    new_available,
    previous_reserved,
    new_reserved,
    previous_sold,
    new_sold,
    note,
    idempotency_key
  ) values (
    p_menu_item_id,
    v_item.name,
    'stock_correction',
    v_diff,
    v_stock.quantity_available,
    p_corrected_available,
    v_stock.quantity_reserved,
    v_stock.quantity_reserved,
    v_stock.quantity_sold,
    v_stock.quantity_sold,
    nullif(btrim(coalesce(p_note, '')), ''),
    p_idempotency_key
  )
  returning id into v_movement_id;

  v_result := jsonb_build_object(
    'replayed', false,
    'menuItemId', p_menu_item_id,
    'quantityAvailable', p_corrected_available,
    'quantityReserved', v_stock.quantity_reserved,
    'quantitySold', v_stock.quantity_sold,
    'difference', v_diff,
    'movementId', v_movement_id
  );

  insert into public.stock_operation_receipts (idempotency_key, operation_type, result_json)
  values (p_idempotency_key, 'stock_correction', v_result);

  return v_result;
end;
$$;

create or replace function public.stock_order_transition_rpc(
  p_action text,
  p_order_number text,
  p_items jsonb,
  p_idempotency_key text,
  p_note text default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_receipt jsonb;
  v_elem jsonb;
  v_item record;
  v_stock record;
  v_res record;
  v_qty integer;
  v_drink_ids uuid[] := '{}';
  v_new_avail integer;
  v_new_res integer;
  v_new_sold integer;
begin
  if p_action not in ('reserve', 'release', 'complete', 'reopen') then
    raise exception 'INVALID_ACTION: Unsupported stock order action.';
  end if;

  if p_order_number is null or btrim(p_order_number) = '' then
    raise exception 'INVALID_ORDER: Order number is required.';
  end if;

  select result_json into v_receipt
  from public.stock_operation_receipts
  where idempotency_key = p_idempotency_key;

  if found then
    return v_receipt || jsonb_build_object('replayed', true);
  end if;

  -- Aggregate quantities by menu_item_id in temp table and verify menu items
  create temp table if not exists _tmp_order_stock_lines (
    menu_item_id uuid primary key,
    quantity integer not null
  ) on commit delete rows;
  delete from _tmp_order_stock_lines;

  if p_items is not null then
    for v_elem in select * from jsonb_array_elements(p_items)
    loop
      v_qty := (v_elem->>'quantity')::integer;
      if v_qty is null or v_qty <= 0 then
        raise exception 'INVALID_QUANTITY: Order quantity must be a positive whole number.';
      end if;

      select id, name, category, is_active into v_item
      from public.menu_items
      where id = (v_elem->>'menuItemId')::uuid;

      if not found then
        raise exception 'NOT_FOUND: Menu item % not found.', v_elem->>'menuItemId';
      end if;

      if p_action = 'reserve' and not v_item.is_active then
        raise exception 'ITEM_INACTIVE: Cannot add "%" because it is deactivated.', v_item.name;
      end if;

      -- Chaat items never affect stock quantities
      if v_item.category = 'cool_drinks' then
        insert into _tmp_order_stock_lines (menu_item_id, quantity)
        values (v_item.id, v_qty)
        on conflict (menu_item_id) do update
          set quantity = _tmp_order_stock_lines.quantity + excluded.quantity;
      end if;
    end loop;
  end if;

  -- If order is Chaat-only (no cool drinks), still record idempotent receipt
  if not exists (select 1 from _tmp_order_stock_lines) and p_action = 'reserve' then
    v_receipt := jsonb_build_object(
      'replayed', false,
      'orderNumber', p_order_number,
      'action', p_action,
      'affectedDrinks', 0
    );
    insert into public.stock_operation_receipts (idempotency_key, operation_type, related_order_number, result_json)
    values (p_idempotency_key, 'order_' || p_action, p_order_number, v_receipt);
    return v_receipt;
  end if;

  if p_action = 'reserve' then
    -- Lock stock_items in consistent sorted menu_item_id order to prevent deadlocks
    for v_item in
      select t.menu_item_id, t.quantity, mi.name
      from _tmp_order_stock_lines t
      join public.menu_items mi on mi.id = t.menu_item_id
      order by t.menu_item_id
    loop
      if exists (
        select 1 from public.order_stock_reservations r
        where r.order_number = p_order_number and r.menu_item_id = v_item.menu_item_id and r.status = 'reserved'
      ) then
        raise exception 'ALREADY_RESERVED: Stock already reserved for order %.', p_order_number;
      end if;

      select * into v_stock
      from public.stock_items
      where menu_item_id = v_item.menu_item_id
      for update;

      if not found or v_stock.quantity_available < v_item.quantity then
        raise exception 'INSUFFICIENT_STOCK: Insufficient stock for "%". Available: %, requested: %.',
          v_item.name, coalesce(v_stock.quantity_available, 0), v_item.quantity;
      end if;

      v_new_avail := v_stock.quantity_available - v_item.quantity;
      v_new_res := v_stock.quantity_reserved + v_item.quantity;

      update public.stock_items
      set quantity_available = v_new_avail,
          quantity_reserved = v_new_res
      where menu_item_id = v_item.menu_item_id;

      insert into public.order_stock_reservations (order_number, menu_item_id, quantity, status)
      values (p_order_number, v_item.menu_item_id, v_item.quantity, 'reserved')
      on conflict (order_number, menu_item_id) do update
        set quantity = excluded.quantity,
            status = 'reserved';

      insert into public.stock_movements (
        menu_item_id, item_name_snapshot, movement_type, quantity_changed,
        previous_available, new_available, previous_reserved, new_reserved,
        previous_sold, new_sold, related_order_number, note, idempotency_key
      ) values (
        v_item.menu_item_id, v_item.name, 'order_reserved', -v_item.quantity,
        v_stock.quantity_available, v_new_avail, v_stock.quantity_reserved, v_new_res,
        v_stock.quantity_sold, v_stock.quantity_sold, p_order_number,
        nullif(btrim(coalesce(p_note, '')), ''),
        p_idempotency_key || ':' || v_item.menu_item_id::text
      );

      v_drink_ids := array_append(v_drink_ids, v_item.menu_item_id);
    end loop;

  elsif p_action = 'release' then
    for v_res in
      select r.menu_item_id, r.quantity, mi.name
      from public.order_stock_reservations r
      join public.menu_items mi on mi.id = r.menu_item_id
      where r.order_number = p_order_number and r.status = 'reserved'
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
      where order_number = p_order_number and menu_item_id = v_res.menu_item_id;

      insert into public.stock_movements (
        menu_item_id, item_name_snapshot, movement_type, quantity_changed,
        previous_available, new_available, previous_reserved, new_reserved,
        previous_sold, new_sold, related_order_number, note, idempotency_key
      ) values (
        v_res.menu_item_id, v_res.name, 'order_released', v_res.quantity,
        v_stock.quantity_available, v_new_avail, v_stock.quantity_reserved, v_new_res,
        v_stock.quantity_sold, v_stock.quantity_sold, p_order_number,
        nullif(btrim(coalesce(p_note, '')), ''),
        p_idempotency_key || ':' || v_res.menu_item_id::text
      );

      v_drink_ids := array_append(v_drink_ids, v_res.menu_item_id);
    end loop;

  elsif p_action = 'complete' then
    for v_res in
      select r.menu_item_id, r.quantity, mi.name
      from public.order_stock_reservations r
      join public.menu_items mi on mi.id = r.menu_item_id
      where r.order_number = p_order_number and r.status = 'reserved'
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
      where order_number = p_order_number and menu_item_id = v_res.menu_item_id;

      insert into public.stock_movements (
        menu_item_id, item_name_snapshot, movement_type, quantity_changed,
        previous_available, new_available, previous_reserved, new_reserved,
        previous_sold, new_sold, related_order_number, note, idempotency_key
      ) values (
        v_res.menu_item_id, v_res.name, 'order_sold', v_res.quantity,
        v_stock.quantity_available, v_stock.quantity_available, v_stock.quantity_reserved, v_new_res,
        v_stock.quantity_sold, v_new_sold, p_order_number,
        nullif(btrim(coalesce(p_note, '')), ''),
        p_idempotency_key || ':' || v_res.menu_item_id::text
      );

      v_drink_ids := array_append(v_drink_ids, v_res.menu_item_id);
    end loop;

  elsif p_action = 'reopen' then
    for v_res in
      select r.menu_item_id, r.quantity, mi.name
      from public.order_stock_reservations r
      join public.menu_items mi on mi.id = r.menu_item_id
      where r.order_number = p_order_number and r.status = 'sold'
      order by r.menu_item_id
    loop
      select * into v_stock
      from public.stock_items
      where menu_item_id = v_res.menu_item_id
      for update;

      v_new_sold := greatest(0, v_stock.quantity_sold - v_res.quantity);
      v_new_res := v_stock.quantity_reserved + v_res.quantity;

      update public.stock_items
      set quantity_reserved = v_new_res,
          quantity_sold = v_new_sold
      where menu_item_id = v_res.menu_item_id;

      update public.order_stock_reservations
      set status = 'reserved'
      where order_number = p_order_number and menu_item_id = v_res.menu_item_id;

      insert into public.stock_movements (
        menu_item_id, item_name_snapshot, movement_type, quantity_changed,
        previous_available, new_available, previous_reserved, new_reserved,
        previous_sold, new_sold, related_order_number, note, idempotency_key
      ) values (
        v_res.menu_item_id, v_res.name, 'order_restored', v_res.quantity,
        v_stock.quantity_available, v_stock.quantity_available, v_stock.quantity_reserved, v_new_res,
        v_stock.quantity_sold, v_new_sold, p_order_number,
        nullif(btrim(coalesce(p_note, '')), ''),
        p_idempotency_key || ':' || v_res.menu_item_id::text
      );

      v_drink_ids := array_append(v_drink_ids, v_res.menu_item_id);
    end loop;
  end if;

  v_receipt := jsonb_build_object(
    'replayed', false,
    'orderNumber', p_order_number,
    'action', p_action,
    'affectedDrinks', coalesce(array_length(v_drink_ids, 1), 0)
  );

  insert into public.stock_operation_receipts (idempotency_key, operation_type, related_order_number, result_json)
  values (p_idempotency_key, 'order_' || p_action, p_order_number, v_receipt);

  return v_receipt;
end;
$$;

revoke all on function public.stock_receive_rpc(uuid, integer, text, text) from public, anon, authenticated;
revoke all on function public.stock_correct_rpc(uuid, integer, text, text) from public, anon, authenticated;
revoke all on function public.stock_order_transition_rpc(text, text, jsonb, text, text) from public, anon, authenticated;

grant execute on function public.stock_receive_rpc(uuid, integer, text, text) to service_role;
grant execute on function public.stock_correct_rpc(uuid, integer, text, text) to service_role;
grant execute on function public.stock_order_transition_rpc(text, text, jsonb, text, text) to service_role;
