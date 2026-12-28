-- Add two editable contact phone numbers to operational_settings
-- Note: Old orders are preserved in the database for Sales Reports & Order History.
alter table public.operational_settings
  add column if not exists contact_phone_1 text not null default '',
  add column if not exists contact_phone_2 text not null default '';
