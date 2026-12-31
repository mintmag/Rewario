-- Stage 9.5.117 — Atomic customer replies to support cases.

CREATE OR REPLACE FUNCTION public.reply_to_support_ticket_atomic(
  p_user_id uuid,
  p_ticket_id uuid,
  p_message text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_ticket public.support_tickets%ROWTYPE;
  v_message_id uuid := gen_random_uuid();
  v_now timestamptz := pg_catalog.now();
  v_event_type text := 'customer_replied';
BEGIN
  IF p_user_id IS NULL OR p_ticket_id IS NULL OR p_message IS NULL
    OR pg_catalog.length(pg_catalog.btrim(p_message)) NOT BETWEEN 2 AND 4000
  THEN
    RAISE EXCEPTION 'Invalid support reply.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_ticket
  FROM public.support_tickets
  WHERE id = p_ticket_id AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Support case not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_ticket.ticket_status IN ('closed','cancelled') THEN
    RAISE EXCEPTION 'This support case is closed.' USING ERRCODE = '55000';
  END IF;

  IF v_ticket.ticket_status = 'resolved' THEN
    v_event_type := 'reopened';
    UPDATE public.support_tickets
    SET ticket_status = 'reopened',
        resolved_at = NULL,
        closed_at = NULL,
        last_customer_response_at = v_now,
        updated_at = v_now
    WHERE id = p_ticket_id;
  ELSE
    UPDATE public.support_tickets
    SET last_customer_response_at = v_now,
        updated_at = v_now
    WHERE id = p_ticket_id;
  END IF;

  INSERT INTO public.support_ticket_messages (
    id, ticket_id, sender_user_id, sender_type, message_type,
    message_body, is_internal_note, delivery_channel, created_at
  ) VALUES (
    v_message_id, p_ticket_id, p_user_id, 'customer', 'text',
    pg_catalog.btrim(p_message), false, 'in_app', v_now
  );

  INSERT INTO public.support_ticket_events (
    ticket_id, event_type, previous_value, new_value,
    event_description, actor_user_id, event_metadata, created_at
  ) VALUES (
    p_ticket_id, v_event_type,
    CASE WHEN v_event_type = 'reopened' THEN pg_catalog.jsonb_build_object('status','resolved') ELSE NULL END,
    CASE WHEN v_event_type = 'reopened' THEN pg_catalog.jsonb_build_object('status','reopened') ELSE NULL END,
    CASE WHEN v_event_type = 'reopened' THEN 'Customer replied to a resolved case; case reopened.' ELSE 'Customer added a reply.' END,
    p_user_id, '{}'::jsonb, v_now
  );

  RETURN pg_catalog.jsonb_build_object(
    'ticket_id', p_ticket_id,
    'message_id', v_message_id,
    'ticket_reference', v_ticket.ticket_reference,
    'ticket_status', CASE WHEN v_event_type = 'reopened' THEN 'reopened' ELSE v_ticket.ticket_status END,
    'created_at', v_now
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.reply_to_support_ticket_atomic(uuid,uuid,text)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.reply_to_support_ticket_atomic(uuid,uuid,text)
  TO service_role;

COMMENT ON FUNCTION public.reply_to_support_ticket_atomic(uuid,uuid,text) IS
'Atomically appends a customer-visible reply to a ticket owned by the verified customer. Reopens resolved cases and rejects closed/cancelled cases. Service-role only.';
