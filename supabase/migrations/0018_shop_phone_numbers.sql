alter table public.operational_settings
  add column if not exists phone_number_1 text not null default '',
  add column if not exists phone_number_2 text not null default '';
