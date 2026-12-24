# Tirupati Chaat Centre — Shop Counter Management Website

Production-oriented shop counter management system built with **Next.js (App Router, TypeScript)**, **Tailwind CSS**, and **Supabase (PostgreSQL + Realtime)** with a zero-setup **Local SQLite Dev Mode** (`node:sqlite`) for offline development before connecting Supabase.

---

## Implemented Scope

- **Phase 1 — Foundation:**
  - Modular Next.js App Router architecture + server-only database repository abstraction (`Local SQLite` / `Supabase PostgreSQL`)
  - Complete SQL schema & migrations in `supabase/migrations/`
  - Server-side shared staff PIN authentication (`scrypt` salted hash, rate limiting, signed `HttpOnly` cookie, DB-tracked sessions)
  - Automatic 30-minute inactivity locking + instant manual Lock + PIN change (current PIN + confirmation)
  - Responsive touch-friendly 10-page navigation shell (desktop sidebar + mobile bottom bar & slide-over drawer)
  - Light & dark theme switching persisted across reloads
- **Order History Exports:** PDF and Excel exports include separate Chaat and Cool Drinks item tables, category subtotals, completed-order parcel charges, and a final total. Pending and cancelled items remain visible but are excluded from sales subtotals.
- **Deployment:** Vercel and Render deployment configuration is included. Production deployments use Supabase; local SQLite is for development only.

- **Phase 2 — Menu Management:**
  - Separate **Chaat Center** (26 initial items) and **Cool Drinks** (23 initial items) categories imported from `Tirupati_Chaat_and_Beverages_Price_List.xlsx`
  - Add new item (name + category, duplicate-checked, initial price assigned strictly by controlled server/database configuration)
  - Edit item name and category only (staff cannot edit selling prices)
  - Deactivate / reactivate items with confirmation (no permanent delete; historical order records stay intact)
  - Real-time multi-device sync via Server-Sent Events (`/api/events`) and Supabase Realtime Broadcast when connected

---

## Environment Variables

Copy `.env.example` to `.env.local` and configure as needed:

| Variable | Required | Description |
|---|---|---|
| `DATABASE_MODE` | No (`auto`) | `auto` uses Supabase when credentials exist, otherwise local SQLite (`.data/shop.sqlite`). Set `local` or `supabase` to force a mode. |
| `NEXT_PUBLIC_SUPABASE_URL` | When using Supabase | Your Supabase project URL (`https://<project-ref>.supabase.co`). |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Optional (Supabase) | Public anon/publishable key used only for non-sensitive Realtime Broadcast signals. |
| `SUPABASE_SERVICE_ROLE_KEY` | When using Supabase | **Server-only** service role key (never expose to browser). |
| `SESSION_SECRET` | Prod (`>=16 chars`) | HMAC key for signing staff session cookies. Auto-generated in `.data/.session-secret` during local dev if omitted. |
| `INITIAL_SHOP_PIN` | No (`1234`) | Initial shared counter PIN seeded on first-ever database setup. Change immediately in **Settings**. |
| `CONTROLLED_DEFAULT_CHAAT_PRICE_INR` | No (`50`) | Server-controlled default price (INR) when adding a Chaat item not pre-listed in `controlled_price_catalog`. |
| `CONTROLLED_DEFAULT_COOL_DRINK_PRICE_INR` | No (`20`) | Server-controlled default price (INR) when adding a Cool Drink not pre-listed in `controlled_price_catalog`. |

---

## Local Development Setup

```bash
npm install
cp .env.example .env.local
npm run dev
```

Open `http://localhost:3000`.
- Default first-run PIN (if `INITIAL_SHOP_PIN` is unchanged): `1234` (change it immediately on the **Settings** page).
- Local SQLite database is stored automatically in `.data/shop.sqlite`.

### Controlled Developer Menu Pricing CLI
Because selling prices cannot be edited by staff through the website, developers/owners can configure custom prices via CLI (local dev) or SQL migrations (Supabase):

```bash
npm run menu:admin -- list
npm run menu:admin -- add --name "Cheese Sev Puri" --category chaat_center --price 70
npm run menu:admin -- set-price --name "Cheese Sev Puri" --category chaat_center --price 75
```

---

## Connecting Supabase (Cloud Database & Production Deployment)

1. Create a free Supabase project at [supabase.com](https://supabase.com).
   - **Free-Tier Notes:** 500 MB database limit, 5 GB uncached + 5 GB cached egress/month, up to 200 concurrent Realtime connections, no automatic daily backups, and projects pause after **7 days of inactivity** (manually resumable from the dashboard).
2. Run the SQL migrations in order in the Supabase **SQL Editor** (or via Supabase CLI `supabase db push`):
   1. `supabase/migrations/0001_initial_schema.sql`
   2. `supabase/migrations/0002_seed_initial_menu.sql`
   3. `supabase/migrations/0003_security_rls.sql`
3. Add `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and a strong `SESSION_SECRET` to `.env.local` (or your hosting provider's environment settings).
4. Set `DATABASE_MODE=supabase` (or keep `auto`).

### Production Deployment Guide

See [`DEPLOYMENT.md`](./DEPLOYMENT.md) for the step-by-step Vercel and Render deployment instructions, Supabase setup, environment variables, and migration notes. A `render.yaml` Blueprint and `vercel.json` configuration are included.

**Important:** production must use Supabase. Vercel and free Render instances do not provide persistent local SQLite storage. The uploaded SQLite database is preserved separately in `private-data-backup/shop.sqlite` and is excluded from Git; it is not automatically imported into Supabase.

