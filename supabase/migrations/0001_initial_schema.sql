-- Phase 1 & Phase 2 Core Database Schema for Tirupati Chaat Centre
-- Target: PostgreSQL 15+ (Supabase)

create extension if not exists pgcrypto;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- 1. Single shared shop PIN authentication configuration
create table if not exists public.shop_auth_config (
  id smallint primary key default 1 check (id = 1),
  pin_hash text not null,
  pin_updated_at timestamptz not null default now(),
  failed_attempts integer not null default 0 check (failed_attempts >= 0),
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_shop_auth_config_updated_at on public.shop_auth_config;
create trigger trg_shop_auth_config_updated_at
  before update on public.shop_auth_config
  for each row execute function public.set_updated_at();

-- 2. Active staff sessions (30-minute sliding inactivity expiration)
create table if not exists public.staff_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  device_label text not null default 'Counter Browser',
  is_active boolean not null default true,
  last_activity_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists staff_sessions_active_expires_idx
  on public.staff_sessions (is_active, expires_at);

-- 3. Operational settings (non-branding operational preferences only)
create table if not exists public.operational_settings (
  id smallint primary key default 1 check (id = 1),
  inactivity_timeout_minutes integer not null default 30 check (inactivity_timeout_minutes between 5 and 120),
  sound_alerts_enabled boolean not null default true,
  compact_cards_enabled boolean not null default false,
  default_chaat_price_paise integer not null default 5000 check (default_chaat_price_paise > 0 and default_chaat_price_paise <= 1000000),
  default_cool_drink_price_paise integer not null default 2000 check (default_cool_drink_price_paise > 0 and default_cool_drink_price_paise <= 1000000),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_operational_settings_updated_at on public.operational_settings;
create trigger trg_operational_settings_updated_at
  before update on public.operational_settings
  for each row execute function public.set_updated_at();

insert into public.operational_settings (id)
values (1)
on conflict (id) do nothing;

-- 4. Menu categories
create table if not exists public.menu_categories (
  slug text primary key check (slug in ('chaat_center', 'cool_drinks')),
  name text not null unique,
  description text not null,
  sort_order smallint not null unique,
  created_at timestamptz not null default now()
);

insert into public.menu_categories (slug, name, description, sort_order)
values
  ('chaat_center', 'Chaat Center', 'Freshly prepared chaat plates and specialties', 1),
  ('cool_drinks', 'Cool Drinks', 'Bottled water, juices, energy drinks and tins', 2)
on conflict (slug) do update
  set name = excluded.name,
      description = excluded.description,
      sort_order = excluded.sort_order;

-- 5. Controlled developer-managed pricing catalog (used for initial fixed prices)
create table if not exists public.controlled_price_catalog (
  id uuid primary key default gen_random_uuid(),
  category text not null references public.menu_categories(slug) on update restrict on delete restrict,
  normalized_name text not null check (char_length(normalized_name) >= 2),
  display_name text not null check (char_length(btrim(display_name)) between 2 and 80),
  price_paise integer not null check (price_paise > 0 and price_paise <= 1000000),
  created_at timestamptz not null default now(),
  constraint controlled_price_catalog_cat_norm_unique unique (category, normalized_name)
);

-- 6. Menu items (soft deactivation only; never permanently deleted)
create table if not exists public.menu_items (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 2 and 80),
  normalized_name text not null check (char_length(normalized_name) >= 2),
  category text not null references public.menu_categories(slug) on update restrict on delete restrict,
  price_paise integer not null check (price_paise > 0 and price_paise <= 1000000),
  price_source text not null default 'catalog' check (price_source in ('catalog', 'controlled_default', 'dev_setup')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint menu_items_cat_norm_unique unique (category, normalized_name)
);

create index if not exists menu_items_category_active_name_idx
  on public.menu_items (category, is_active, name);

drop trigger if exists trg_menu_items_updated_at on public.menu_items;
create trigger trg_menu_items_updated_at
  before update on public.menu_items
  for each row execute function public.set_updated_at();

-- 7. Future-phase foundation tables (Stock & Orders) with referential integrity
create table if not exists public.stock_items (
  id uuid primary key default gen_random_uuid(),
  menu_item_id uuid not null unique references public.menu_items(id) on update restrict on delete restrict,
  quantity_available integer not null default 0 check (quantity_available >= 0),
  low_stock_threshold integer not null default 5 check (low_stock_threshold >= 0),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_stock_items_updated_at on public.stock_items;
create trigger trg_stock_items_updated_at
  before update on public.stock_items
  for each row execute function public.set_updated_at();

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  order_number text not null unique,
  status text not null check (status in ('active', 'completed', 'cancelled')),
  order_type text not null check (order_type in ('dine_in', 'parcel')),
  subtotal_paise integer not null check (subtotal_paise >= 0),
  parcel_charge_paise integer not null default 0 check (parcel_charge_paise >= 0),
  total_paise integer not null check (total_paise >= 0),
  notes text,
  cancellation_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  cancelled_at timestamptz
);

create index if not exists orders_status_created_at_idx
  on public.orders (status, created_at desc);

drop trigger if exists trg_orders_updated_at on public.orders;
create trigger trg_orders_updated_at
  before update on public.orders
  for each row execute function public.set_updated_at();

create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on update restrict on delete restrict,
  menu_item_id uuid not null references public.menu_items(id) on update restrict on delete restrict,
  item_name_snapshot text not null,
  category_snapshot text not null check (category_snapshot in ('chaat_center', 'cool_drinks')),
  unit_price_paise_snapshot integer not null check (unit_price_paise_snapshot > 0),
  quantity integer not null check (quantity > 0),
  line_total_paise integer not null check (line_total_paise > 0),
  created_at timestamptz not null default now()
);

create index if not exists order_items_order_id_idx
  on public.order_items (order_id);

create index if not exists order_items_menu_item_id_idx
  on public.order_items (menu_item_id);
