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


-- Provisional physical print preferences. These are selectable in a draft so
-- customers can express size/stock/finish preferences, but they are NOT marked
-- production-ready and cannot proceed to quote, payment or printer dispatch.
WITH sizes AS (
  SELECT * FROM (VALUES
    ('standard','Standard',120::numeric,168::numeric),
    ('large','Large',150::numeric,210::numeric),
    ('giant','Giant',210::numeric,294::numeric),
    ('mega_giant','Mega-Giant',300::numeric,420::numeric)
  ) AS s(tier,label,width_mm,height_mm)
), stocks AS (
  SELECT * FROM (VALUES
    ('silk_350','Premium silk-coated',350,'matte'::text,'Premium smooth coated stock; finish preference only.'),
    ('uncoated_300','Natural uncoated',300,'uncoated'::text,'Natural uncoated stock with a tactile paper surface.'),
    ('soft_touch_350','Soft-touch matte',350,'soft_touch'::text,'Soft-touch laminated matte surface.'),
    ('linen_350','Linen textured',350,'textured'::text,'Linen-style tactile texture.'),
    ('pearl_350','Pearl metallic',350,'metallic'::text,'Pearlescent metallic effect stock.'),
    ('cotton_400','Cotton textured',400,'textured'::text,'Premium cotton-textured stock.')
  ) AS p(code,label,gsm,finish,description)
), inserted_specs AS (
  INSERT INTO public.surprise_print_specifications (
    specification_code,specification_name,description,card_width_mm,card_height_mm,
    card_orientation,paper_type,paper_weight_gsm,print_sides,finish_type,fold_type,
    bleed_required,safe_margin_mm,supports_front_personalisation,
    supports_inside_personalisation,supports_back_personalisation,supports_full_bleed,
    is_active,display_order,size_tier,production_ready,production_readiness_note,
    production_ready_by,production_ready_at,metadata
  )
  SELECT
    'RW-' || upper(s.tier) || '-' || upper(p.code),
    s.label || ' · ' || p.label,
    p.description || ' This is a customer preference only; final production proof and pricing are pending.',
    s.width_mm,s.height_mm,'portrait',p.label,p.gsm,'double',p.finish,'none',
    true,5,true,false,true,true,true,
    row_number() over (order by s.width_mm,p.code)::integer,
    s.tier,false,null,null,null,
    jsonb_build_object('provisional',true,'requires_vendor_proof',true,'quote_required',true,'aspect_ratio','5:7')
  FROM sizes s CROSS JOIN stocks p
  ON CONFLICT (specification_code) DO NOTHING
  RETURNING id,specification_code
);
-- This is a separate statement intentionally: PostgreSQL data-modifying CTEs
-- The full bootstrap smoke test verifies all 24 selectable, zero-priced options.
-- share one snapshot, so a sibling SELECT cannot see rows inserted by the CTE.
-- Running the option seed after the specification INSERT makes all 24 rows visible.
INSERT INTO public.surprise_print_options (
  option_code,option_name,description,specification_id,print_method,finish_type,
  premium_option,country_code,currency_code,base_price_minor,setup_fee_minor,
  additional_copy_fee_minor,estimated_production_hours,is_active,display_order,
  metadata,is_customer_selectable,is_temporarily_unavailable
)
SELECT
  'RW-PREF-' || upper(s.specification_code),
  s.specification_name,
  'Preference only. Final printer proof, production approval and a confirmed quote are required before payment or dispatch.',
  s.id,'digital',
  CASE WHEN s.specification_code LIKE '%SILK_350' THEN 'matte'
       WHEN s.specification_code LIKE '%UNCOATED_300' THEN 'uncoated'
       WHEN s.specification_code LIKE '%SOFT_TOUCH_350' THEN 'soft_touch'
       WHEN s.specification_code LIKE '%PEARL_350' THEN 'metallic'
       ELSE 'textured' END,
  s.specification_code LIKE '%SOFT_TOUCH_350' OR s.specification_code LIKE '%PEARL_350' OR s.specification_code LIKE '%COTTON_400',
  'NG','NGN',0,0,0,NULL,TRUE,
  row_number() OVER (ORDER BY s.specification_code)::integer,
  jsonb_build_object('provisional',true,'quote_required',true,'production_ready',false),
  TRUE,FALSE
FROM public.surprise_print_specifications s
WHERE s.specification_code LIKE 'RW-%'
  AND s.metadata->>'provisional'='true'
ON CONFLICT (option_code) DO UPDATE SET
  option_name=EXCLUDED.option_name,
  description=EXCLUDED.description,
  specification_id=EXCLUDED.specification_id,
  country_code='NG',
  currency_code='NGN',
  base_price_minor=0,
  setup_fee_minor=0,
  additional_copy_fee_minor=0,
  estimated_production_hours=NULL,
  is_active=TRUE,
  metadata=EXCLUDED.metadata,
  is_customer_selectable=TRUE,
  is_temporarily_unavailable=FALSE;



-- A single restricted utility-gift category covers electricity, television and
-- internet account payments. It remains disabled until provider adapters and
-- reconciliation are approved; no utility bill is charged by this migration.
ALTER TABLE public.gift_redemption_options
  DROP CONSTRAINT IF EXISTS gift_redemption_options_redemption_type_check;
ALTER TABLE public.gift_redemption_options
  ADD CONSTRAINT gift_redemption_options_redemption_type_check
  CHECK (redemption_type IN ('airtime','data','voucher','partner_service','utility'));

INSERT INTO public.gift_redemption_options (
  option_code,display_name,description,redemption_type,country_code,currency_code,
  minimum_amount_minor,maximum_amount_minor,fulfillment_mode,is_enabled,
  requires_phone,requires_network,requires_offer,details_schema,display_order
)
VALUES (
  'utility_ng','Utility payment','Electricity, television and internet account value. Provider selection and account validation are required before redemption.',
  'utility','NG','NGN',10000,NULL,'manual',false,
  false,false,false,
  jsonb_build_object('fields',jsonb_build_array(
    jsonb_build_object('name','service_type','label','Utility type','type','select','required',true,'options',jsonb_build_array(
      jsonb_build_object('value','electricity','label','Electricity'),
      jsonb_build_object('value','television','label','Television subscription'),
      jsonb_build_object('value','internet','label','Internet subscription')
    )),
    jsonb_build_object('name','provider_code','label','Service provider','type','text','required',true,'max_length',80),
    jsonb_build_object('name','customer_reference','label','Meter, smartcard or account number','type','text','required',true,'max_length',80),
    jsonb_build_object('name','account_type','label','Account type','type','select','required',false,'options',jsonb_build_array(
      jsonb_build_object('value','prepaid','label','Prepaid'),
      jsonb_build_object('value','postpaid','label','Postpaid')
    ))
  )),
  90
)
ON CONFLICT (option_code) DO NOTHING;

-- Keep this seed in a separate statement from the data-modifying specification CTE.
