-- Trusted, short-lived server quotes for digital gift composition routes.
-- Quote records contain customer selections and server-derived prices only.
BEGIN;

CREATE TABLE IF NOT EXISTS public.digital_gift_composition_quotes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  composition_version SMALLINT NOT NULL CHECK (composition_version = 1),
  route TEXT NOT NULL CHECK (route IN ('rewario_credits','merchant_product','electronic_service')),
  composition JSONB NOT NULL CHECK (jsonb_typeof(composition) = 'object'),
  quote_snapshot JSONB NOT NULL CHECK (jsonb_typeof(quote_snapshot) = 'object'),
  subtotal_minor BIGINT NOT NULL CHECK (subtotal_minor > 0),
  fees_minor BIGINT NOT NULL DEFAULT 0 CHECK (fees_minor >= 0),
  total_minor BIGINT NOT NULL CHECK (total_minor > 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'NGN' CHECK (currency_code = 'NGN'),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT digital_gift_quote_total_reconciles CHECK (subtotal_minor + fees_minor = total_minor),
  CONSTRAINT digital_gift_quote_expiry_window CHECK (expires_at > created_at AND expires_at <= created_at + interval '30 minutes')
);

CREATE INDEX IF NOT EXISTS digital_gift_composition_quotes_user_recent_idx
  ON public.digital_gift_composition_quotes(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS digital_gift_composition_quotes_expiry_idx
  ON public.digital_gift_composition_quotes(expires_at)
  WHERE consumed_at IS NULL;

ALTER TABLE public.digital_gift_composition_quotes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.digital_gift_composition_quotes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.digital_gift_composition_quotes TO service_role;

COMMENT ON TABLE public.digital_gift_composition_quotes IS
'Private server-generated, short-lived digital gift quotes. Customer-supplied price and payment state are never authoritative.';

COMMIT;
