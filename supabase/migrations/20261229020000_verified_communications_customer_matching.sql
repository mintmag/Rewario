-- Stage 9.5.267 — verified WhatsApp-to-customer account matching.
-- A provider sender ID may be linked only when it exactly matches a Supabase Auth
-- phone number whose phone_confirmed_at is set. Display names and profile fields
-- are never treated as identity evidence.
BEGIN;

ALTER TABLE public.communication_conversations
  ADD COLUMN IF NOT EXISTS identity_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS identity_verified_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS identity_verification_method text
    CHECK (identity_verification_method IS NULL OR identity_verification_method IN ('whatsapp_provider_sender_matches_confirmed_auth_phone'));

CREATE TABLE IF NOT EXISTS public.communication_identity_link_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.communication_conversations(id) ON DELETE RESTRICT,
  customer_user_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  verification_method text NOT NULL CHECK (verification_method='whatsapp_provider_sender_matches_confirmed_auth_phone'),
  verified_contact_hash text NOT NULL CHECK (verified_contact_hash ~ '^[a-f0-9]{64}$'),
  request_id text,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_communication_identity_link_events_conversation
  ON public.communication_identity_link_events(conversation_id,occurred_at DESC);
ALTER TABLE public.communication_identity_link_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.communication_identity_link_events FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.communication_identity_link_events TO service_role;

CREATE OR REPLACE FUNCTION private.prevent_communication_identity_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $trigger$
BEGIN
  RAISE EXCEPTION 'Communications identity-link events are append-only.' USING ERRCODE='42501';
END;
$trigger$;
REVOKE ALL ON FUNCTION private.prevent_communication_identity_event_mutation() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER communication_identity_link_events_append_only
  BEFORE UPDATE OR DELETE ON public.communication_identity_link_events
  FOR EACH ROW EXECUTE FUNCTION private.prevent_communication_identity_event_mutation();

CREATE OR REPLACE FUNCTION public.admin_match_communication_customer_atomic(
  p_actor_user_id uuid,
  p_conversation_id uuid,
  p_request_id text DEFAULT NULL,
  p_verified_contact_hash text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $function$
DECLARE
  v_conversation public.communication_conversations%ROWTYPE;
  v_customer_id uuid;
  v_contact_hash text;
  v_is_global_admin boolean := false;
  v_has_assignment boolean := false;
BEGIN
  IF p_actor_user_id IS NULL OR p_conversation_id IS NULL
    OR (p_request_id IS NOT NULL AND length(p_request_id)>100)
    OR p_verified_contact_hash IS NULL
    OR length(p_verified_contact_hash) <> 64
    OR p_verified_contact_hash !~ '^[a-f0-9]+$' THEN
    RAISE EXCEPTION 'Invalid identity verification request.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_conversation
  FROM public.communication_conversations
  WHERE id=p_conversation_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Conversation not found.' USING ERRCODE='P0002'; END IF;

  SELECT EXISTS(
    SELECT 1 FROM public.user_roles
    WHERE user_id=p_actor_user_id AND role_key='super_admin'
      AND scope_type='global' AND scope_id='*'
  ) INTO v_is_global_admin;

  SELECT EXISTS(
    SELECT 1
    FROM public.communication_conversation_assignments a
    LEFT JOIN public.regional_support_team_members m
      ON m.team_id=a.assigned_team_id AND m.user_id=p_actor_user_id AND m.member_status='active'
    WHERE a.conversation_id=p_conversation_id AND a.assignment_status='active'
      AND (a.assigned_user_id=p_actor_user_id
        OR (a.assigned_user_id IS NULL AND m.user_id IS NOT NULL)
        OR (m.member_role='team_lead' AND m.user_id IS NOT NULL))
  ) INTO v_has_assignment;

  IF NOT v_is_global_admin AND NOT v_has_assignment THEN
    RAISE EXCEPTION 'Conversation is not assigned to this staff member or team.' USING ERRCODE='42501';
  END IF;

  IF v_conversation.channel <> 'whatsapp'
    OR v_conversation.provider_code <> 'meta_whatsapp'
    OR v_conversation.external_contact_id !~ '^[0-9]{7,20}$' THEN
    RETURN jsonb_build_object('matched',false,'reason','verified_whatsapp_phone_match_unavailable');
  END IF;

  SELECT u.id INTO v_customer_id
  FROM auth.users u
  JOIN public.profiles p ON p.id=u.id
  WHERE u.phone_confirmed_at IS NOT NULL
    AND pg_catalog.regexp_replace(COALESCE(u.phone,''),'[^0-9]','','g') = v_conversation.external_contact_id
  LIMIT 2;

  IF v_customer_id IS NULL THEN
    RETURN jsonb_build_object('matched',false,'reason','no_confirmed_account_phone_match');
  END IF;

  IF v_conversation.linked_user_id IS NOT NULL
    AND v_conversation.linked_user_id <> v_customer_id THEN
    RAISE EXCEPTION 'Conversation is already linked to a different customer account.' USING ERRCODE='23505';
  END IF;
  IF v_conversation.linked_user_id IS NULL AND v_conversation.identity_verified_at IS NOT NULL THEN
    RAISE EXCEPTION 'Conversation has historical identity evidence and requires manual review before relinking.' USING ERRCODE='55000';
  END IF;

  v_contact_hash := p_verified_contact_hash;

  IF v_conversation.linked_user_id IS NULL THEN
    UPDATE public.communication_conversations
    SET linked_user_id=v_customer_id,
        identity_verified_at=now(),
        identity_verified_by=p_actor_user_id,
        identity_verification_method='whatsapp_provider_sender_matches_confirmed_auth_phone',
        updated_at=now()
    WHERE id=p_conversation_id;

    INSERT INTO public.communication_identity_link_events(
      conversation_id,customer_user_id,actor_user_id,verification_method,verified_contact_hash,request_id
    ) VALUES (
      p_conversation_id,v_customer_id,p_actor_user_id,
      'whatsapp_provider_sender_matches_confirmed_auth_phone',v_contact_hash,p_request_id
    );
  ELSIF v_conversation.identity_verified_at IS NULL
    OR v_conversation.identity_verification_method IS DISTINCT FROM 'whatsapp_provider_sender_matches_confirmed_auth_phone' THEN
    RAISE EXCEPTION 'Existing account link has no matching verification evidence; manual review is required.' USING ERRCODE='55000';
  END IF;

  RETURN jsonb_build_object(
    'matched',true,
    'linked_user_id',v_customer_id,
    'verification_method','whatsapp_provider_sender_matches_confirmed_auth_phone',
    'already_linked',v_conversation.linked_user_id IS NOT NULL
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_match_communication_customer_atomic(uuid,uuid,text,text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_match_communication_customer_atomic(uuid,uuid,text,text)
  TO service_role;

COMMENT ON COLUMN public.communication_conversations.identity_verified_at IS
'Timestamp of verified customer identity link; never set from provider display name or unverified profile phone.';
COMMENT ON COLUMN public.communication_conversations.identity_verification_method IS
'Explicit evidence used to link a communications conversation to a Rewario customer account.';
COMMENT ON TABLE public.communication_identity_link_events IS
'Append-only audit record for staff-approved communications-to-customer identity links.';

COMMIT;
 THEN
    RAISE EXCEPTION 'Invalid identity verification request.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_conversation
  FROM public.communication_conversations
  WHERE id=p_conversation_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Conversation not found.' USING ERRCODE='P0002'; END IF;

  SELECT EXISTS(
    SELECT 1 FROM public.user_roles
    WHERE user_id=p_actor_user_id AND role_key='super_admin'
      AND scope_type='global' AND scope_id='*'
  ) INTO v_is_global_admin;

  SELECT EXISTS(
    SELECT 1
    FROM public.communication_conversation_assignments a
    LEFT JOIN public.regional_support_team_members m
      ON m.team_id=a.assigned_team_id AND m.user_id=p_actor_user_id AND m.member_status='active'
    WHERE a.conversation_id=p_conversation_id AND a.assignment_status='active'
      AND (a.assigned_user_id=p_actor_user_id OR m.user_id IS NOT NULL)
  ) INTO v_has_assignment;

  IF NOT v_is_global_admin AND NOT v_has_assignment THEN
    RAISE EXCEPTION 'Conversation is not assigned to this staff member or team.' USING ERRCODE='42501';
  END IF;

  IF v_conversation.channel <> 'whatsapp'
    OR v_conversation.provider_code <> 'meta_whatsapp'
    OR v_conversation.external_contact_id !~ '^[0-9]{7,20}$' THEN
    RETURN jsonb_build_object('matched',false,'reason','verified_whatsapp_phone_match_unavailable');
  END IF;

  SELECT u.id INTO v_customer_id
  FROM auth.users u
  WHERE u.phone_confirmed_at IS NOT NULL
    AND pg_catalog.regexp_replace(COALESCE(u.phone,''),'[^0-9]','','g') = v_conversation.external_contact_id
  LIMIT 2;

  IF v_customer_id IS NULL THEN
    RETURN jsonb_build_object('matched',false,'reason','no_confirmed_account_phone_match');
  END IF;

  IF v_conversation.linked_user_id IS NOT NULL
    AND v_conversation.linked_user_id <> v_customer_id THEN
    RAISE EXCEPTION 'Conversation is already linked to a different customer account.' USING ERRCODE='23505';
  END IF;

  v_contact_hash := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_conversation.external_contact_id,'UTF8')),'hex'
  );

  IF v_conversation.linked_user_id IS NULL THEN
    UPDATE public.communication_conversations
    SET linked_user_id=v_customer_id,
        identity_verified_at=now(),
        identity_verified_by=p_actor_user_id,
        identity_verification_method='whatsapp_provider_sender_matches_confirmed_auth_phone',
        updated_at=now()
    WHERE id=p_conversation_id;

    INSERT INTO public.communication_identity_link_events(
      conversation_id,customer_user_id,actor_user_id,verification_method,verified_contact_hash,request_id
    ) VALUES (
      p_conversation_id,v_customer_id,p_actor_user_id,
      'whatsapp_provider_sender_matches_confirmed_auth_phone',v_contact_hash,p_request_id
    );
  ELSIF v_conversation.identity_verified_at IS NULL
    OR v_conversation.identity_verification_method IS DISTINCT FROM 'whatsapp_provider_sender_matches_confirmed_auth_phone' THEN
    RAISE EXCEPTION 'Existing account link has no matching verification evidence; manual review is required.' USING ERRCODE='55000';
  END IF;

  RETURN jsonb_build_object(
    'matched',true,
    'linked_user_id',v_customer_id,
    'verification_method','whatsapp_provider_sender_matches_confirmed_auth_phone',
    'already_linked',v_conversation.linked_user_id IS NOT NULL
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_match_communication_customer_atomic(uuid,uuid,text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_match_communication_customer_atomic(uuid,uuid,text)
  TO service_role;

COMMENT ON COLUMN public.communication_conversations.identity_verified_at IS
'Timestamp of verified customer identity link; never set from provider display name or unverified profile phone.';
COMMENT ON COLUMN public.communication_conversations.identity_verification_method IS
'Explicit evidence used to link a communications conversation to a Rewario customer account.';
COMMENT ON TABLE public.communication_identity_link_events IS
'Append-only audit record for staff-approved communications-to-customer identity links.';

COMMIT;
