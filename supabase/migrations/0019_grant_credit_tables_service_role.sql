-- Ensure service_role has full access to credit_customers and credit_payments
-- while keeping direct public/anon/authenticated access disabled.
alter table public.credit_customers enable row level security;
alter table public.credit_payments enable row level security;

revoke all on table public.credit_customers from public, anon, authenticated;
revoke all on table public.credit_payments from public, anon, authenticated;

grant select, insert, update, delete on table public.credit_customers to service_role;
grant select, insert, update, delete on table public.credit_payments to service_role;
