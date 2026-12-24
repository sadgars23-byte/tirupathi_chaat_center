-- Phase 2 Initial Menu Seed Data
-- Imports 26 Chaat Center items and 23 Cool Drinks items from Tirupati_Chaat_and_Beverages_Price_List.xlsx
-- Idempotent: safe to re-run without duplicating rows or overwriting existing edits.

with initial_items (category, display_name, normalized_name, price_paise) as (
  values
    -- Chaat Center (26 items)
    ('chaat_center', 'Pani Puri', 'pani puri', 3000),
    ('chaat_center', 'Masala Puri', 'masala puri', 3500),
    ('chaat_center', 'Bhel Puri', 'bhel puri', 4000),
    ('chaat_center', 'Sev Puri', 'sev puri', 4000),
    ('chaat_center', 'Bhel Samosa', 'bhel samosa', 5000),
    ('chaat_center', 'Dahi Puri', 'dahi puri', 5000),
    ('chaat_center', 'Gobi Chat', 'gobi chat', 5000),
    ('chaat_center', 'Masala Chat', 'masala chat', 5000),
    ('chaat_center', 'Samosa Chat', 'samosa chat', 5000),
    ('chaat_center', 'Papad Chat', 'papad chat', 5000),
    ('chaat_center', 'Cutlet Chat', 'cutlet chat', 5000),
    ('chaat_center', 'Tamota Chat', 'tamota chat', 5000),
    ('chaat_center', 'Paneer Chat', 'paneer chat', 6000),
    ('chaat_center', 'Mixed Chat', 'mixed chat', 6000),
    ('chaat_center', 'Baby Corn Chat', 'baby corn chat', 6000),
    ('chaat_center', 'Mushroom Chat', 'mushroom chat', 6000),
    ('chaat_center', 'Dahi Baby Corn Chat', 'dahi baby corn chat', 6500),
    ('chaat_center', 'Dahi Mushroom Chat', 'dahi mushroom chat', 6500),
    ('chaat_center', 'Dahi Paneer Chat', 'dahi paneer chat', 6500),
    ('chaat_center', 'Dahi Tamota Chat', 'dahi tamota chat', 6000),
    ('chaat_center', 'Dahi Gobi Chat', 'dahi gobi chat', 6000),
    ('chaat_center', 'Dahi Samosa Chat', 'dahi samosa chat', 6000),
    ('chaat_center', 'Dahi Papad Chat', 'dahi papad chat', 6000),
    ('chaat_center', 'Dahi Cutlet Chat', 'dahi cutlet chat', 6000),
    ('chaat_center', 'Dahi Masala Chat', 'dahi masala chat', 6000),
    ('chaat_center', 'Dahi Mixed Chat', 'dahi mixed chat', 6500),

    -- Cool Drinks (23 items from Beverages Register)
    ('cool_drinks', 'Water Small', 'water small', 1000),
    ('cool_drinks', 'Water Big', 'water big', 2000),
    ('cool_drinks', 'Orange 500 ML', 'orange 500 ml', 2000),
    ('cool_drinks', 'Power Up 500 ML', 'power up 500 ml', 2000),
    ('cool_drinks', 'Cola 500 ML', 'cola 500 ml', 2000),
    ('cool_drinks', 'Lemon 500 ML', 'lemon 500 ml', 2000),
    ('cool_drinks', 'Soda 500 ML', 'soda 500 ml', 2000),
    ('cool_drinks', 'Mango Small', 'mango small', 1000),
    ('cool_drinks', 'Gold', 'gold', 1000),
    ('cool_drinks', 'Gluco Energy', 'gluco energy', 1000),
    ('cool_drinks', 'Nimbo', 'nimbo', 1000),
    ('cool_drinks', 'Apple', 'apple', 1000),
    ('cool_drinks', 'Jeera', 'jeera', 1000),
    ('cool_drinks', 'Lemon', 'lemon', 1000),
    ('cool_drinks', 'Orange', 'orange', 1000),
    ('cool_drinks', 'Campa Zero (Tin)', 'campa zero (tin)', 3000),
    ('cool_drinks', 'Gold Boost (Tin)', 'gold boost (tin)', 3000),
    ('cool_drinks', 'Power Up (Tin)', 'power up (tin)', 3000),
    ('cool_drinks', 'Sun Crush (Tin)', 'sun crush (tin)', 3000),
    ('cool_drinks', 'Gold Boost Pet', 'gold boost pet', 2000),
    ('cool_drinks', 'Power Up Small', 'power up small', 1000),
    ('cool_drinks', 'Mango Big', 'mango big', 2000),
    ('cool_drinks', 'Campa Energy Berry', 'campa energy berry', 1000)
)
insert into public.controlled_price_catalog (category, normalized_name, display_name, price_paise)
select category, normalized_name, display_name, price_paise
from initial_items
on conflict (category, normalized_name) do update
  set display_name = excluded.display_name,
      price_paise = excluded.price_paise;

insert into public.menu_items (name, normalized_name, category, price_paise, price_source, is_active)
select display_name, normalized_name, category, price_paise, 'catalog', true
from public.controlled_price_catalog
on conflict (category, normalized_name) do nothing;
