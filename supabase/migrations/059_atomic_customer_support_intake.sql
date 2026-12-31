-- Stage 9.5.116 — Atomic customer support case intake.
-- Extends the existing Stage 9.8.18 support schema; does not recreate it.

ALTER TABLE public.support_tickets
  DROP CONSTRAINT IF EXISTS support_tickets_ticket_category_check;

ALTER TABLE public.support_tickets
  ADD CONSTRAINT support_tickets_ticket_category_check
  CHECK (ticket_category IN (
    'account','payments','airtime_data','bill_payments',
    'digital_gifts','physical_surprises','marketplace',
    'delivery','rewards','referrals','travel','mobility',
    'merchant','partner','corporate_gifting','technical',
    'complaint','suggestion','other'
  ));

CREATE OR REPLACE FUNCTION public.create_support_ticket_atomic(
  p_user_id uuid,
  p_category text,
  p_subject text,
  p_message text,
  p_related_entity_type text DEFAULT NULL,
  p_related_entity_id uuid DEFAULT NULL,
  p_preferred_contact_channel text DEFAULT 'in_app'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_ticket_id uuid := gen_random_uuid();
  v_ticket_reference text;
  v_now timestamptz := pg_catalog.now();
BEGIN
  IF p_user_id IS NULL
    OR p_category IS NULL
    OR p_category NOT IN (
      'account','payments','airtime_data','bill_payments',
      'digital_gifts','physical_surprises','marketplace',
      'delivery','rewards','referrals','travel','mobility',
      'merchant','partner','corporate_gifting','technical',
      'complaint','suggestion','other'
    )
    OR p_subject IS NULL
    OR pg_catalog.length(pg_catalog.btrim(p_subject)) NOT BETWEEN 4 AND 120
    OR p_message IS NULL
    OR pg_catalog.length(pg_catalog.btrim(p_message)) NOT BETWEEN 10 AND 4000
    OR (p_related_entity_type IS NULL) <> (p_related_entity_id IS NULL)
    OR (p_related_entity_type IS NOT NULL AND p_related_entity_type NOT IN (
      'transaction','payment','gift','redemption','surprise_order',
      'delivery','airtime','data','bill_payment','marketplace_order',
      'corporate_campaign'
    ))
    OR p_preferred_contact_channel NOT IN ('in_app','whatsapp','phone','email','other')
  THEN
    RAISE EXCEPTION 'Invalid support case details.' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user_id) THEN
    RAISE EXCEPTION 'Customer account not found.' USING ERRCODE = '23503';
  END IF;

  v_ticket_reference := 'RW-' ||
    pg_catalog.to_char(v_now AT TIME ZONE 'UTC', 'YYYYMMDD') || '-' ||
    pg_catalog.upper(pg_catalog.substr(pg_catalog.replace(v_ticket_id::text, '-', ''), 1, 8));

  INSERT INTO public.support_tickets (
    id, ticket_reference, user_id, ticket_category, subject,
    initial_message, priority, ticket_status, visibility,
    related_entity_type, related_entity_id, source_channel,
    preferred_contact_channel, created_at, updated_at
  ) VALUES (
    v_ticket_id, v_ticket_reference, p_user_id, p_category, pg_catalog.btrim(p_subject),
    pg_catalog.btrim(p_message), 'normal', 'open', 'customer_support',
    p_related_entity_type, p_related_entity_id, 'in_app',
    p_preferred_contact_channel, v_now, v_now
  );

  INSERT INTO public.support_ticket_messages (
    ticket_id, sender_user_id, sender_type, message_type,
    message_body, is_internal_note, delivery_channel, created_at
  ) VALUES (
    v_ticket_id, p_user_id, 'customer', 'text',
    pg_catalog.btrim(p_message), false, 'in_app', v_now
  );

  INSERT INTO public.support_ticket_events (
    ticket_id, event_type, event_description, actor_user_id,
    event_metadata, created_at
  ) VALUES (
    v_ticket_id, 'ticket_created', 'Customer support case created.',
    p_user_id, pg_catalog.jsonb_build_object('source_channel','in_app'), v_now
  );

  RETURN pg_catalog.jsonb_build_object(
    'id', v_ticket_id,
    'ticket_reference', v_ticket_reference,
    'ticket_category', p_category,
    'subject', pg_catalog.btrim(p_subject),
    'ticket_status', 'open',
    'created_at', v_now
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.create_support_ticket_atomic(
  uuid,text,text,text,text,uuid,text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_support_ticket_atomic(
  uuid,text,text,text,text,uuid,text
) TO service_role;

COMMENT ON FUNCTION public.create_support_ticket_atomic(
  uuid,text,text,text,text,uuid,text
) IS 'Atomically creates a customer support ticket, initial public message and immutable creation event. Only trusted Edge Functions may invoke it after verifying the customer JWT.';
