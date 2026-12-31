BEGIN;

CREATE OR REPLACE FUNCTION public.create_gift_redemption_session(
    p_gift_id UUID,
    p_access_token_hash TEXT,
    p_expires_at TIMESTAMPTZ,
    p_recipient_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_gift public.digital_gifts%ROWTYPE;
    v_session public.gift_access_sessions%ROWTYPE;
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
    IF p_gift_id IS NULL
       OR p_access_token_hash IS NULL
       OR p_access_token_hash !~ '^[a-f0-9]{64}$'
       OR p_expires_at IS NULL
       OR p_expires_at <= v_now
       OR p_expires_at > v_now + INTERVAL '15 minutes'
    THEN
        RAISE EXCEPTION 'Gift redemption session request is invalid.';
    END IF;

    SELECT * INTO v_gift
    FROM public.digital_gifts g
    WHERE g.id = p_gift_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_gift.status NOT IN ('opened', 'partially_redeemed')
       OR v_gift.remaining_value_minor <= 0
       OR (v_gift.expires_at IS NOT NULL AND v_gift.expires_at <= v_now)
    THEN
        RAISE EXCEPTION 'Gift is unavailable for redemption.';
    END IF;

    INSERT INTO public.gift_access_sessions (
        gift_id, recipient_user_id, access_token_hash, session_scope,
        session_status, expires_at, metadata
    )
    VALUES (
        p_gift_id, p_recipient_user_id, p_access_token_hash, 'redemption',
        'active', p_expires_at,
        pg_catalog.jsonb_build_object('source', 'recipient_redemption_authorization')
    )
    RETURNING * INTO v_session;

    INSERT INTO public.gift_access_attempts (
        gift_id, attempt_type, attempt_result, recipient_user_id, failure_reason, metadata
    )
    VALUES (
        p_gift_id, 'redemption_secret', 'successful', p_recipient_user_id, NULL,
        pg_catalog.jsonb_build_object('session_scope', 'redemption', 'session_id', v_session.id)
    );

    INSERT INTO public.gift_events (
        gift_id, event_type, actor_type, actor_user_id, event_visibility,
        event_source, description, metadata
    )
    VALUES (
        p_gift_id, 'gift_redemption_authorized', 'recipient', p_recipient_user_id,
        'sender_and_recipient', 'edge_function',
        'Recipient successfully verified the separate gift redemption secret.',
        pg_catalog.jsonb_build_object('session_scope', 'redemption', 'session_id', v_session.id)
    );

    RETURN pg_catalog.jsonb_build_object(
        'session_id', v_session.id,
        'session_expires_at', v_session.expires_at,
        'gift_status', v_gift.status,
        'remaining_value_minor', v_gift.remaining_value_minor::TEXT,
        'currency_code', pg_catalog.btrim(v_gift.currency_code),
        'currency_exponent', v_gift.currency_exponent
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.create_gift_redemption_session(UUID, TEXT, TIMESTAMPTZ, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_gift_redemption_session(UUID, TEXT, TIMESTAMPTZ, UUID)
TO service_role;

DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.create_gift_redemption_session(uuid,text,timestamp with time zone,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.create_gift_redemption_session(uuid,text,timestamp with time zone,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated',
        'public.create_gift_redemption_session(uuid,text,timestamp with time zone,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 045 verification failed: redemption session RPC permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.create_gift_redemption_session(UUID, TEXT, TIMESTAMPTZ, UUID) IS
'Creates a short-lived redemption-scoped recipient session after a trusted Edge Function verifies the separate redemption secret. Does not debit gift value or create a redemption order.';

COMMIT;
