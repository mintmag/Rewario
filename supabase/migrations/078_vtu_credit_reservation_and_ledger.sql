-- Rewario VTU purchase ledger and atomic credit reservation.
-- Provider credentials remain in Edge Function Secrets; this migration stores no secrets.

BEGIN;

CREATE TABLE IF NOT EXISTS public.vtu_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  credit_account_id UUID NOT NULL REFERENCES public.credit_accounts(id) ON DELETE RESTRICT,
  service_type TEXT NOT NULL CHECK (service_type IN ('airtime','data')),
  network_code TEXT NOT NULL CHECK (network_code IN ('mtn','airtel','glo','9mobile')),
  recipient_phone TEXT NOT NULL CHECK (recipient_phone ~ '^\\+234[789][01][0-9]{8}$'),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0 AND amount_minor % 100 = 0),
  currency_code CHAR(3) NOT NULL DEFAULT 'NGN' CHECK (currency_code = 'NGN'),
  product_code TEXT,
  provider_code TEXT NOT NULL DEFAULT 'vtpass' CHECK (provider_code = 'vtpass'),
  provider_request_id TEXT NOT NULL UNIQUE,
  provider_transaction_id TEXT,
  status TEXT NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved','processing','succeeded','failed','unknown','refunded')),
  failure_code TEXT,
  failure_message TEXT,
  provider_response_summary JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(provider_response_summary) = 'object'),
  credit_ledger_debit_id UUID REFERENCES public.credit_ledger_entries(id) ON DELETE RESTRICT,
  credit_ledger_refund_id UUID REFERENCES public.credit_ledger_entries(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  CONSTRAINT vtu_transaction_user_idempotency_unique UNIQUE(user_id,idempotency_key),
  CONSTRAINT vtu_transaction_refund_pair CHECK (
    (status = 'refunded' AND credit_ledger_refund_id IS NOT NULL)
    OR (status <> 'refunded' AND credit_ledger_refund_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS vtu_transactions_user_created_idx
  ON public.vtu_transactions(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS vtu_transactions_status_created_idx
  ON public.vtu_transactions(status,created_at)
  WHERE status IN ('reserved','processing','unknown');

ALTER TABLE public.vtu_transactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.vtu_transactions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.vtu_transactions TO service_role;
GRANT UPDATE (status,provider_transaction_id,failure_code,failure_message,provider_response_summary,credit_ledger_debit_id,credit_ledger_refund_id,updated_at,completed_at)
  ON TABLE public.vtu_transactions TO service_role;

CREATE OR REPLACE FUNCTION public.reserve_vtu_purchase(
  p_user_id UUID,
  p_service_type TEXT,
  p_network_code TEXT,
  p_recipient_phone TEXT,
  p_amount_minor BIGINT,
  p_product_code TEXT,
  p_provider_request_id TEXT,
  p_idempotency_key TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_account public.credit_accounts%ROWTYPE;
  v_tx public.vtu_transactions%ROWTYPE;
  v_debit_id UUID;
  v_id UUID;
BEGIN
  IF p_user_id IS NULL
    OR p_service_type NOT IN ('airtime','data')
    OR p_network_code NOT IN ('mtn','airtel','glo','9mobile')
    OR p_recipient_phone !~ '^\\+234[789][01][0-9]{8}$'
    OR p_amount_minor IS NULL OR p_amount_minor <= 0 OR p_amount_minor % 100 <> 0
    OR (p_service_type = 'data' AND (p_product_code IS NULL OR length(btrim(p_product_code)) NOT BETWEEN 2 AND 100))
    OR (p_service_type = 'airtime' AND p_product_code IS NOT NULL)
    OR p_provider_request_id IS NULL OR p_provider_request_id !~ '^[0-9]{12}[A-Za-z0-9_-]{1,32}$'
    OR p_idempotency_key IS NULL OR length(p_idempotency_key) NOT BETWEEN 16 AND 200
    OR p_idempotency_key !~ '^[A-Za-z0-9._:-]+$' THEN
    RAISE EXCEPTION 'Invalid VTU purchase reservation.';
  END IF;

  SELECT * INTO v_tx
  FROM public.vtu_transactions
  WHERE user_id = p_user_id AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_tx.service_type <> p_service_type
      OR v_tx.network_code <> p_network_code
      OR v_tx.recipient_phone <> p_recipient_phone
      OR v_tx.amount_minor <> p_amount_minor
      OR v_tx.product_code IS DISTINCT FROM p_product_code THEN
      RAISE EXCEPTION 'VTU idempotency key conflicts with another purchase.';
    END IF;
    RETURN jsonb_build_object(
      'transaction_id',v_tx.id,'request_id',v_tx.provider_request_id,
      'status',v_tx.status,'amount_minor',v_tx.amount_minor,'replayed',true
    );
  END IF;

  SELECT * INTO v_account
  FROM public.credit_accounts
  WHERE user_id = p_user_id AND account_type = 'general'
    AND currency_code = 'NGN' AND status = 'active'
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'An active Rewario Credit account is required.'; END IF;

  v_id := gen_random_uuid();

  INSERT INTO public.vtu_transactions(
    id,user_id,credit_account_id,service_type,network_code,recipient_phone,
    amount_minor,product_code,provider_request_id,idempotency_key
  ) VALUES (
    v_id,p_user_id,v_account.id,p_service_type,p_network_code,p_recipient_phone,
    p_amount_minor,p_product_code,p_provider_request_id,p_idempotency_key
  );

  v_debit_id := public.post_credit_ledger_entry(
    v_account.id,'purchase','debit',p_amount_minor,
    'vtu-debit:' || v_id::text,'vtu_transaction',v_id::text,
    'VTU purchase reservation',
    jsonb_build_object('service_type',p_service_type,'network',p_network_code,'provider','vtpass'),
    p_user_id
  );

  UPDATE public.vtu_transactions
  SET credit_ledger_debit_id = v_debit_id, updated_at = now()
  WHERE id = v_id;

  RETURN jsonb_build_object(
    'transaction_id',v_id,'request_id',p_provider_request_id,
    'status','reserved','amount_minor',p_amount_minor,'replayed',false
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_vtu_provider_outcome(
  p_transaction_id UUID,
  p_provider_status TEXT,
  p_provider_transaction_id TEXT DEFAULT NULL,
  p_failure_code TEXT DEFAULT NULL,
  p_failure_message TEXT DEFAULT NULL,
  p_response_summary JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_tx public.vtu_transactions%ROWTYPE;
  v_refund_id UUID;
  v_next TEXT;
BEGIN
  IF p_transaction_id IS NULL
    OR p_provider_status NOT IN ('processing','succeeded','failed','unknown')
    OR p_response_summary IS NULL OR jsonb_typeof(p_response_summary) <> 'object'
    OR pg_column_size(p_response_summary) > 8192 THEN
    RAISE EXCEPTION 'Invalid VTU provider outcome.';
  END IF;

  SELECT * INTO v_tx FROM public.vtu_transactions
  WHERE id = p_transaction_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'VTU transaction not found.'; END IF;

  IF v_tx.status IN ('succeeded','refunded') THEN
    IF v_tx.status = 'succeeded' AND p_provider_status = 'succeeded' THEN
      RETURN jsonb_build_object('transaction_id',v_tx.id,'status',v_tx.status,'replayed',true);
    END IF;
    RAISE EXCEPTION 'A terminal VTU transaction cannot be overwritten.';
  END IF;

  IF v_tx.status NOT IN ('reserved','processing','unknown') THEN
    RAISE EXCEPTION 'VTU transaction is not eligible for provider reconciliation.';
  END IF;
  IF v_tx.status = 'reserved' AND p_provider_status NOT IN ('processing','succeeded','failed','unknown') THEN
    RAISE EXCEPTION 'Invalid provider outcome for a reserved VTU transaction.';
  END IF;

  v_next := p_provider_status;

  IF p_provider_status = 'failed' THEN
    IF v_tx.credit_ledger_refund_id IS NULL THEN
      v_refund_id := public.post_credit_ledger_entry(
        v_tx.credit_account_id,'refund','credit',v_tx.amount_minor,
        'vtu-refund:' || v_tx.id::text,'vtu_transaction',v_tx.id::text,
        'Refund for unsuccessful VTU purchase',
        jsonb_build_object('provider','vtpass','failure_code',p_failure_code),
        v_tx.user_id
      );
    ELSE
      v_refund_id := v_tx.credit_ledger_refund_id;
    END IF;
    v_next := 'refunded';
  END IF;

  UPDATE public.vtu_transactions
  SET status = v_next,
      provider_transaction_id = COALESCE(p_provider_transaction_id,provider_transaction_id),
      failure_code = CASE WHEN p_provider_status = 'failed' THEN left(p_failure_code,100) ELSE NULL END,
      failure_message = CASE WHEN p_provider_status = 'failed' THEN left(p_failure_message,500) ELSE NULL END,
      provider_response_summary = p_response_summary,
      credit_ledger_refund_id = COALESCE(v_refund_id,credit_ledger_refund_id),
      updated_at = now(),
      completed_at = CASE WHEN v_next IN ('succeeded','refunded') THEN COALESCE(completed_at,now()) ELSE completed_at END
  WHERE id = v_tx.id;

  RETURN jsonb_build_object('transaction_id',v_tx.id,'status',v_next,'replayed',false);
END;
$function$;

REVOKE ALL ON FUNCTION public.reserve_vtu_purchase(UUID,TEXT,TEXT,TEXT,BIGINT,TEXT,TEXT,TEXT)
  FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.record_vtu_provider_outcome(UUID,TEXT,TEXT,TEXT,TEXT,JSONB)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_vtu_purchase(UUID,TEXT,TEXT,TEXT,BIGINT,TEXT,TEXT,TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.record_vtu_provider_outcome(UUID,TEXT,TEXT,TEXT,TEXT,JSONB)
  TO service_role;

COMMENT ON TABLE public.vtu_transactions IS
'Server-managed airtime and data purchase records. Credit reservations and refunds are posted to the immutable Rewario Credit ledger.';
COMMENT ON FUNCTION public.reserve_vtu_purchase(UUID,TEXT,TEXT,TEXT,BIGINT,TEXT,TEXT,TEXT) IS
'Atomically reserves general Rewario Credit through the append-only ledger and creates an idempotent VTU transaction.';
COMMENT ON FUNCTION public.record_vtu_provider_outcome(UUID,TEXT,TEXT,TEXT,TEXT,JSONB) IS
'Records VTpass outcome and atomically refunds a definitively failed purchase through the append-only credit ledger.';

COMMIT;
