-- Rewario card design collection: 320 curated system templates.
-- This seeds renderer-backed designs, not fictitious print sizes, stock or supplier claims.
-- Physical checkout remains gated by separately verified print specifications/options.
WITH families AS (
  SELECT * FROM (VALUES
    ('birthday','Birthday'),('wedding','Wedding'),('anniversary','Anniversary'),
    ('romance','Romance'),('valentines-day','Valentine'),('mothers-day','Mother''s Day'),
    ('fathers-day','Father''s Day'),('graduation','Graduation'),('congratulations','Congratulations'),
    ('thank-you','Appreciation'),('get-well-soon','Encouragement'),('christmas','Festive'),
    ('eid','Eid'),('new-baby','New Baby'),('corporate','Corporate'),('just-because','Just Because')
  ) AS f(category_code,family_name)
), palettes AS (
  SELECT * FROM (VALUES
    (1,'#4B1025','#D6B36A','#F9EEDB'),
    (2,'#173D35','#C7A66A','#F5EBDD'),
    (3,'#24365A','#D7BD8A','#F4F0E8'),
    (4,'#6A3150','#E3B7C5','#FFF4F2'),
    (5,'#3F332B','#C5A77A','#F7F0E3'),
    (6,'#6B4A24','#E8D4A7','#FFF9EA'),
    (7,'#263F47','#B9D0C9','#F0F6F1'),
    (8,'#563A70','#D8C2E8','#FBF6FF'),
    (9,'#5A2630','#D9A18A','#FFF2E9'),
    (10,'#25304A','#A9B7D4','#F4F6FB')
  ) AS p(n,base,accent,canvas)
)
INSERT INTO public.gift_card_designs (
  category_id, design_code, design_name, design_description, design_type,
  supported_contexts, design_version, aspect_ratio, layout_config, theme_config,
  typography_config, decoration_config, is_premium, is_featured, is_active,
  publication_status, display_order
)
SELECT
  c.id,
  'RW-LUX-' || upper(lpad(row_number() over (order by f.category_code,variants.variant_no)::text,3,'0')),
  f.family_name || ' · ' || lpad(variants.variant_no::text,2,'0'),
  'A Rewario signature card composition from the ' || f.family_name || ' collection.',
  CASE WHEN p.n IN (3,6,9) THEN 'premium' ELSE 'standard' END,
  ARRAY['digital_gift','physical_surprise','corporate_gift']::text[],
  1,
  'portrait',
  jsonb_build_object('template_key','rewario-luxe-portrait-v1','canvas_width',600,'canvas_height',840,'family',f.category_code,'variant',variants.variant_no,'logo_back_required',true),
  jsonb_build_object('base',p.base,'accent',p.accent,'canvas',p.canvas,'family',f.category_code,'variant',variants.variant_no,'background_style',
    CASE (variants.variant_no % 5) WHEN 0 THEN 'silk' WHEN 1 THEN 'gradient' WHEN 2 THEN 'editorial' WHEN 3 THEN 'botanical' ELSE 'geometric' END),
  jsonb_build_object('heading','elegant-serif','body','modern-sans','accent','editorial-serif'),
  jsonb_build_object('ornament',CASE (variants.variant_no % 6) WHEN 0 THEN 'foil-lines' WHEN 1 THEN 'botanical' WHEN 2 THEN 'arch' WHEN 3 THEN 'starburst' WHEN 4 THEN 'ribbon' ELSE 'minimal' END,
    'foil_accent',true,'safe_area_mm',5),
  (variants.variant_no IN (3,6,9,12,15,18)),
  (variants.variant_no = 1),
  true,
  'published',
  (row_number() over (order by f.category_code,variants.variant_no))::integer
FROM families f
CROSS JOIN generate_series(1,20) AS variants(variant_no)
JOIN palettes p ON p.n = ((variants.variant_no - 1) % 10) + 1
JOIN public.gift_design_categories c ON c.category_code=f.category_code
ON CONFLICT (design_code) DO NOTHING;

-- The sender's design is an inner-card choice; the envelope is always Rewario Signature.
ALTER TABLE public.digital_gifts
  ADD COLUMN IF NOT EXISTS gift_choice_mode text NOT NULL DEFAULT 'free_choice',
  ADD COLUMN IF NOT EXISTS selected_redemption_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.digital_gifts
  DROP CONSTRAINT IF EXISTS digital_gifts_gift_choice_mode_check;
ALTER TABLE public.digital_gifts
  ADD CONSTRAINT digital_gifts_gift_choice_mode_check
  CHECK (gift_choice_mode IN ('free_choice','restricted'));

ALTER TABLE public.digital_gifts
  DROP CONSTRAINT IF EXISTS digital_gifts_redemption_snapshot_object_check;
ALTER TABLE public.digital_gifts
  ADD CONSTRAINT digital_gifts_redemption_snapshot_object_check
  CHECK (jsonb_typeof(selected_redemption_snapshot)='object');

COMMENT ON COLUMN public.digital_gifts.gift_choice_mode IS
'free_choice means recipient chooses among eligible merchant/partner and Rewario value services; restricted means sender has selected a specific eligible merchant/partner item or value service.';
COMMENT ON COLUMN public.digital_gifts.selected_redemption_snapshot IS
'Immutable server-validated restricted-gift selection snapshot. Does not contain Surprises supplier marketplace data.';
