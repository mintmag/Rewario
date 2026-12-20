-- REWARIO
-- STAGE 9.5.104
-- ITEM-LEVEL PHYSICAL SURPRISE FULFILMENT IDENTITY AND VERIFIED HANDOFF
--
-- Each paid Surprise line item receives a permanent internal identity.
-- The human-readable label is safe for staff to match physical goods;
-- the opaque scan UUID contains no recipient or supplier information.
-- Scan/checkpoint writes remain backend-only. Edge Functions must verify
-- the staff member's scoped fulfilment permission before recording them.

BEGIN;

-- One canonical item identity per Surprise line item. The composite key
-- prevents an identity from being attached to an item under another order.
ALTER TABLE public.surprise_order_items
  ADD CONSTRAINT surprise_order_items_id_order_unique UNIQUE (id, order_id);

CREATE TABLE public.surprise_item_fulfilment_identities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL,
  surprise_order_item_id UUID NOT NULL UNIQUE,
  item_reference TEXT NOT NULL UNIQUE,
  scan_identifier UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT surprise_item_identity_reference_format
    CHECK (item_reference ~ '^RWSI-[0-9]{6}-[A-F0-9]{8}$'),
  CONSTRAINT surprise_item_identity_item_order_fk
    FOREIGN KEY (surprise_order_item_id, order_id)
    REFERENCES public.surprise_order_items(id, order_id)
    ON DELETE RESTRICT
);

CREATE INDEX surprise_item_identity_order_idx
  ON public.surprise_item_fulfilment_identities(order_id);

CREATE TABLE public.surprise_item_fulfilment_checkpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL,
  surprise_order_item_id UUID NOT NULL,
  checkpoint_code TEXT NOT NULL CHECK (
    checkpoint_code IN (
      'payment_verified',
      'item_available_confirmed',
      'item_picked',
      'item_packed',
      'final_package_verified',
      'handed_to_carrier',
      'delivery_confirmed'
    )
  ),
  staff_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  station_reference TEXT,
  evidence_reference TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  checkpoint_metadata JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (pg_catalog.jsonb_typeof(checkpoint_metadata) = 'object'),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT surprise_item_checkpoint_item_order_fk
    FOREIGN KEY (surprise_order_item_id, order_id)
    REFERENCES public.surprise_order_items(id, order_id)
    ON DELETE RESTRICT,
  CONSTRAINT surprise_item_checkpoint_once_per_stage
    UNIQUE (surprise_order_item_id, checkpoint_code)
);

CREATE INDEX surprise_item_checkpoints_order_idx
  ON public.surprise_item_fulfilment_checkpoints(order_id, recorded_at);

CREATE INDEX surprise_item_checkpoints_staff_idx
  ON public.surprise_item_fulfilment_checkpoints(staff_user_id, recorded_at DESC);

-- Every item is assigned its identity at insertion. The trigger uses only
-- server-generated values; callers cannot choose or reuse another item's ID.
CREATE OR REPLACE FUNCTION private.assign_surprise_item_fulfilment_identity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_reference TEXT;
BEGIN
  v_reference :=
    'RWSI-' ||
    pg_catalog.to_char(pg_catalog.clock_timestamp(), 'YYMMDD') ||
    '-' ||
    pg_catalog.upper(pg_catalog.substr(
      pg_catalog.replace(gen_random_uuid()::text, '-', ''),
      1,
      8
    ));

  INSERT INTO public.surprise_item_fulfilment_identities (
    order_id,
    surprise_order_item_id,
    item_reference
  )
  VALUES (NEW.order_id, NEW.id, v_reference);

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.assign_surprise_item_fulfilment_identity()
  FROM PUBLIC, anon, authenticated;

CREATE TRIGGER surprise_order_item_assign_fulfilment_identity
AFTER INSERT ON public.surprise_order_items
FOR EACH ROW
EXECUTE FUNCTION private.assign_surprise_item_fulfilment_identity();

-- Backfill any legacy line items before enforcing operational use.
INSERT INTO public.surprise_item_fulfilment_identities (
  order_id,
  surprise_order_item_id,
  item_reference
)
SELECT
  i.order_id,
  i.id,
  'RWSI-' ||
  pg_catalog.to_char(i.created_at, 'YYMMDD') ||
  '-' ||
  pg_catalog.upper(pg_catalog.substr(
    pg_catalog.replace(gen_random_uuid()::text, '-', ''),
    1,
    8
  ))
FROM public.surprise_order_items AS i
ON CONFLICT (surprise_order_item_id) DO NOTHING;

-- Checkpoints are append-only. The database enforces the sequence and the
-- order/payment relationship; the Edge Function enforces staff RBAC.
CREATE OR REPLACE FUNCTION private.validate_surprise_item_fulfilment_checkpoint()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_payment_status TEXT;
  v_order_status TEXT;
  v_previous_required TEXT;
BEGIN
  SELECT o.payment_status, o.order_status
    INTO v_payment_status, v_order_status
    FROM public.surprise_orders AS o
   WHERE o.id = NEW.order_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Surprise order not found';
  END IF;

  IF NEW.checkpoint_code = 'payment_verified' THEN
    IF v_payment_status <> 'paid'
       OR v_order_status IN ('draft', 'payment_pending', 'payment_failed', 'cancelled', 'refund_pending', 'refunded')
    THEN
      RAISE EXCEPTION 'Payment must be confirmed before fulfilment verification';
    END IF;
    RETURN NEW;
  END IF;

  v_previous_required := CASE NEW.checkpoint_code
    WHEN 'item_available_confirmed' THEN 'payment_verified'
    WHEN 'item_picked' THEN 'item_available_confirmed'
    WHEN 'item_packed' THEN 'item_picked'
    WHEN 'final_package_verified' THEN 'item_packed'
    WHEN 'handed_to_carrier' THEN 'final_package_verified'
    WHEN 'delivery_confirmed' THEN 'handed_to_carrier'
    ELSE NULL
  END;

  IF v_previous_required IS NULL OR NOT EXISTS (
    SELECT 1
      FROM public.surprise_item_fulfilment_checkpoints AS c
     WHERE c.surprise_order_item_id = NEW.surprise_order_item_id
       AND c.checkpoint_code = v_previous_required
  ) THEN
    RAISE EXCEPTION 'Required previous fulfilment checkpoint is missing';
  END IF;

  IF v_payment_status <> 'paid'
     OR v_order_status IN ('cancelled', 'refund_pending', 'payment_failed', 'refunded')
  THEN
    RAISE EXCEPTION 'Order is not eligible for this fulfilment checkpoint';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.validate_surprise_item_fulfilment_checkpoint()
  FROM PUBLIC, anon, authenticated;

CREATE TRIGGER surprise_item_fulfilment_checkpoint_validate
BEFORE INSERT ON public.surprise_item_fulfilment_checkpoints
FOR EACH ROW
EXECUTE FUNCTION private.validate_surprise_item_fulfilment_checkpoint();

CREATE OR REPLACE FUNCTION private.reject_surprise_fulfilment_checkpoint_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Fulfilment identity and checkpoint records are immutable';
END;
$function$;

REVOKE ALL ON FUNCTION private.reject_surprise_fulfilment_checkpoint_mutation()
  FROM PUBLIC, anon, authenticated;

CREATE TRIGGER surprise_item_fulfilment_checkpoint_immutable
BEFORE UPDATE OR DELETE ON public.surprise_item_fulfilment_checkpoints
FOR EACH ROW
EXECUTE FUNCTION private.reject_surprise_fulfilment_checkpoint_mutation();

CREATE TRIGGER surprise_item_fulfilment_identity_immutable
BEFORE UPDATE OR DELETE ON public.surprise_item_fulfilment_identities
FOR EACH ROW
EXECUTE FUNCTION private.reject_surprise_fulfilment_checkpoint_mutation();

-- Surprise customers may read their own public product-line details, but
-- never the supplier relationship, supplier offer, or internal fulfilment notes.
-- Column-level grants preserve the existing own-order RLS policy while keeping
-- procurement identity private even on direct PostgREST table access.
REVOKE SELECT ON public.surprise_order_items FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  order_id,
  product_id,
  variant_id,
  product_name_snapshot,
  variant_name_snapshot,
  product_description_snapshot,
  quantity,
  unit_price_minor,
  line_total_minor,
  currency_code,
  item_personalisation,
  created_at
 ) ON public.surprise_order_items TO authenticated;

-- A stable customer-safe projection avoids accidental SELECT * attempts over
-- internal supplier columns while preserving the sender's own-order RLS.
CREATE OR REPLACE VIEW public.surprise_order_items_customer
WITH (security_invoker = true)
AS
SELECT
  id,
  order_id,
  product_id,
  variant_id,
  product_name_snapshot,
  variant_name_snapshot,
  product_description_snapshot,
  quantity,
  unit_price_minor,
  line_total_minor,
  currency_code,
  item_personalisation,
  created_at
FROM public.surprise_order_items;

REVOKE ALL ON public.surprise_order_items_customer FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.surprise_order_items_customer TO authenticated;

ALTER TABLE public.surprise_item_fulfilment_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.surprise_item_fulfilment_checkpoints ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.surprise_item_fulfilment_identities
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.surprise_item_fulfilment_checkpoints
  FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT ON public.surprise_item_fulfilment_identities TO service_role;
GRANT SELECT, INSERT ON public.surprise_item_fulfilment_checkpoints TO service_role;

COMMENT ON TABLE public.surprise_item_fulfilment_identities IS
'Private one-to-one identity for each Rewario Surprises line item. The item reference is a human-readable staff label; scan_identifier is an opaque QR/barcode lookup key and is not a bearer credential.';

COMMENT ON COLUMN public.surprise_item_fulfilment_identities.item_reference IS
'Permanent internal item label printed/scanned on picking, packing and fulfilment labels. Never use it as a customer or recipient authentication secret.';

COMMENT ON COLUMN public.surprise_item_fulfilment_identities.scan_identifier IS
'Opaque server-generated QR/barcode lookup UUID. A scan must still require authenticated staff and server-side role/scope checks.';

COMMENT ON TABLE public.surprise_item_fulfilment_checkpoints IS
'Append-only item-level fulfilment checkpoints. Composite foreign key binds every scan to the exact order item; checkpoint order is database-enforced.';

COMMIT;
