-- Add the previously agreed sympathy and encouragement occasions.
INSERT INTO public.gift_design_categories (
  category_code, category_name, category_description, display_order
)
VALUES
  ('condolences', 'Condolences', 'Quiet, thoughtful cards for sympathy, remembrance and support.', 50),
  ('encouragement', 'Encouragement', 'Heartfelt cards for hope, reassurance and emotional support.', 110)
ON CONFLICT (category_code) DO NOTHING;

-- Rewario ready-made digital card catalogue
-- Publish the first complete occasion-led collection automatically during migration.
-- This is separate from Card Studio and does not require customers to generate artwork.

WITH categories AS (
  SELECT
    id,
    category_code,
    category_name,
    display_order,
    row_number() OVER (ORDER BY display_order, category_code) - 1 AS category_index
  FROM public.gift_design_categories
  WHERE is_active = TRUE
    AND category_code IN (
      'birthday','wedding','anniversary','romance','condolences',
      'mothers-day','fathers-day','graduation','congratulations','thank-you',
      'encouragement','christmas','eid','new-baby','corporate','just-because'
    )
),
motifs AS (
  SELECT *
  FROM (VALUES
    ('rose-heart', 'Rose & Heart', ARRAY['rose','heart','ribbon']::text[]),
    ('tulip-ribbon', 'Tulip Ribbon', ARRAY['tulip','ribbon']::text[]),
    ('sunflower-leaves', 'Sunflower Garden', ARRAY['sunflower','leaves']::text[]),
    ('lily-petals', 'Lily Petals', ARRAY['lily','petals']::text[]),
    ('balloon-confetti', 'Balloons & Confetti', ARRAY['balloons','confetti']::text[]),
    ('cake-stars', 'Celebration Cake', ARRAY['cake','stars']::text[]),
    ('giftbox-ribbon', 'Ribboned Gift Box', ARRAY['giftbox','ribbon']::text[]),
    ('crown-stars', 'Crown & Starlight', ARRAY['crown','stars']::text[]),
    ('doves-leaves', 'Doves & Leaves', ARRAY['doves','leaves']::text[]),
    ('music-geometric', 'Musical Geometry', ARRAY['music','geometric']::text[]),
    ('moon-stars', 'Moon & Stars', ARRAY['moon','stars']::text[]),
    ('mountain-clouds', 'Mountain Clouds', ARRAY['mountains','clouds']::text[]),
    ('butterfly-petals', 'Butterfly Petals', ARRAY['butterfly','petals']::text[]),
    ('geometric-ribbon', 'Geometric Ribbon', ARRAY['geometric','ribbon']::text[]),
    ('rose-petals', 'Rose Petal Study', ARRAY['rose','petals']::text[]),
    ('tulip-butterfly', 'Tulip & Butterfly', ARRAY['tulip','butterfly']::text[]),
    ('sunflower-butterfly', 'Sunflower & Butterfly', ARRAY['sunflower','butterfly']::text[]),
    ('giftbox-stars', 'Gift Box Starlight', ARRAY['giftbox','stars']::text[]),
    ('leaves-moon', 'Botanical Moon', ARRAY['leaves','moon']::text[]),
    ('heart-ribbon', 'Heart & Ribbon', ARRAY['heart','ribbon']::text[])
  ) AS valueset(motif_code, motif_name, elements)
),
palette_values AS (
  SELECT palette, ordinality AS palette_index
  FROM unnest(ARRAY[
    'burgundy','champagne','emerald','blush','ivory',
    'midnight','crimson','lavender','ocean','sage'
  ]::text[]) WITH ORDINALITY AS p(palette, ordinality)
),
flower_values AS (
  SELECT placement, ordinality AS placement_index
  FROM unnest(ARRAY[
    'balanced','top','bottom','upper-left','upper-right',
    'lower-left','lower-right'
  ]::text[]) WITH ORDINALITY AS p(placement, ordinality)
),
heart_values AS (
  SELECT placement, ordinality AS placement_index
  FROM unnest(ARRAY['balanced','upper-left','upper-right','center']::text[])
    WITH ORDINALITY AS p(placement, ordinality)
),
compositions AS (
  SELECT
    c.id AS category_id,
    c.category_code,
    c.category_name,
    c.display_order AS category_display_order,
    c.category_index,
    m.motif_code,
    m.motif_name,
    m.elements,
    row_number() OVER (ORDER BY m.motif_code) AS stable_motif_order,
    m_order.motif_index,
    palette_values.palette,
    flower_values.placement AS flower_placement,
    heart_values.placement AS heart_placement
  FROM categories c
  CROSS JOIN motifs m
  CROSS JOIN LATERAL (
    SELECT ordinality AS motif_index
    FROM unnest(ARRAY[
      'rose-heart','tulip-ribbon','sunflower-leaves','lily-petals',
      'balloon-confetti','cake-stars','giftbox-ribbon','crown-stars',
      'doves-leaves','music-geometric','moon-stars','mountain-clouds',
      'butterfly-petals','geometric-ribbon','rose-petals','tulip-butterfly',
      'sunflower-butterfly','giftbox-stars','leaves-moon','heart-ribbon'
    ]::text[]) WITH ORDINALITY AS ord(code, ordinality)
    WHERE ord.code = m.motif_code
  ) AS m_order
  JOIN palette_values
    ON palette_values.palette_index = mod(m_order.motif_index - 1 + c.category_index * 3, 10) + 1
  JOIN flower_values
    ON flower_values.placement_index = mod(m_order.motif_index - 1 + c.category_index, 7) + 1
  JOIN heart_values
    ON heart_values.placement_index = mod(m_order.motif_index - 1 + c.category_index, 4) + 1
)
INSERT INTO public.gift_card_designs (
  category_id,
  design_code,
  design_name,
  design_description,
  design_type,
  supported_contexts,
  design_version,
  aspect_ratio,
  layout_config,
  theme_config,
  typography_config,
  decoration_config,
  is_premium,
  premium_price_minor,
  currency_code,
  is_featured,
  is_active,
  publication_status,
  display_order
)
SELECT
  category_id,
  'rw-digital-' || category_code || '-' || motif_code,
  CASE WHEN category_code = 'birthday' AND motif_index = 1
    THEN 'Birthday — Red Roses & Gold Heart'
    ELSE category_name || ' — ' || motif_name
  END,
  CASE WHEN category_code = 'birthday' AND motif_index = 1
    THEN 'A luxury deep-burgundy birthday card with red roses, a champagne-gold heart and refined Rewario detailing. Add your own message; the artwork is ready to select.'
    ELSE 'A Rewario ' || initcap(palette) || ' composition for ' ||
      lower(category_name) || ', featuring ' || lower(motif_name) ||
      ' artwork and editable personal wording.'
  END,
  CASE WHEN category_code = 'corporate' THEN 'corporate' ELSE 'standard' END,
  ARRAY['digital_gift']::text[],
  1,
  'portrait',
  jsonb_build_object(
    'theme', CASE
      WHEN category_code IN ('birthday') THEN 'birthday'
      WHEN category_code IN ('wedding','graduation','congratulations','christmas','new-baby') THEN 'celebration'
      WHEN category_code IN ('anniversary','romance','valentines-day') THEN 'romantic'
      WHEN category_code = 'corporate' THEN 'corporate'
      ELSE 'elegant'
    END,
    'heart_placement', CASE WHEN category_code = 'birthday' AND motif_index = 1 THEN 'upper-right' ELSE heart_placement END,
    'flower_placement', flower_placement,
    'heart_count', CASE WHEN category_code = 'birthday' AND motif_index = 1 THEN 2 WHEN 'heart' = ANY(elements) THEN 2 + mod(motif_index - 1 + category_index, 3) ELSE 0 END,
    'rose_count', CASE WHEN category_code = 'birthday' AND motif_index = 1 THEN 4 WHEN elements && ARRAY['rose','tulip','sunflower','lily']::text[] THEN 2 + mod(motif_index - 1 + category_index, 3) ELSE 0 END,
    'rose_scale', CASE WHEN category_code = 'birthday' AND motif_index = 1 THEN 1.25 ELSE (ARRAY[0.82,0.94,1.0,1.12,1.24]::numeric[])[mod(motif_index - 1 + category_index, 5)::integer + 1] END
  ),
  jsonb_build_object('palette', palette),
  jsonb_build_object(
    'heading_font','Georgia',
    'body_font','Georgia',
    'heading_style','editorial',
    'copy_style','personal'
  ),
  jsonb_build_object('elements', to_jsonb(elements), 'motif_code', motif_code),
  FALSE,
  NULL,
  'NGN',
  motif_index <= 2,
  TRUE,
  'published',
  category_display_order * 100 + motif_index
FROM compositions
ON CONFLICT (design_code) DO NOTHING;

-- Fail the migration rather than silently shipping an incomplete first collection.
DO $$
DECLARE
  published_count INTEGER;
BEGIN
  SELECT count(*)
    INTO published_count
  FROM public.gift_card_designs d
  JOIN public.gift_design_categories c ON c.id = d.category_id
  WHERE d.design_code LIKE 'rw-digital-%'
    AND d.is_active = TRUE
    AND d.publication_status = 'published'
    AND d.supported_contexts @> ARRAY['digital_gift']::text[];

  IF published_count < 320 THEN
    RAISE EXCEPTION 'Rewario ready-made digital card catalogue is incomplete: % of 320 designs are published', published_count;
  END IF;
END;
$$;
