-- Security & Row-Level Security Hardening
-- All application database access runs strictly on the server via SUPABASE_SERVICE_ROLE_KEY
-- after verifying the staff PIN session cookie.
-- Direct public Data API access (anon / authenticated) is disabled on all tables.

alter table public.shop_auth_config enable row level security;
alter table public.staff_sessions enable row level security;
alter table public.operational_settings enable row level security;
alter table public.menu_categories enable row level security;
alter table public.controlled_price_catalog enable row level security;
alter table public.menu_items enable row level security;
alter table public.stock_items enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;

revoke all on table public.shop_auth_config from anon, authenticated;
revoke all on table public.staff_sessions from anon, authenticated;
revoke all on table public.operational_settings from anon, authenticated;
revoke all on table public.menu_categories from anon, authenticated;
revoke all on table public.controlled_price_catalog from anon, authenticated;
revoke all on table public.menu_items from anon, authenticated;
revoke all on table public.stock_items from anon, authenticated;
revoke all on table public.orders from anon, authenticated;
revoke all on table public.order_items from anon, authenticated;
