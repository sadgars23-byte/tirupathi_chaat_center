alter table public.operational_settings
  add column if not exists shop_address text not null default '',
  add column if not exists shop_logo_data_url text;
