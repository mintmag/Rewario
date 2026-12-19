-- ============================================================
-- REWARIO
-- STAGE 9.5.45
-- MIGRATION 044 — SECURE RECIPIENT GIFT REVEAL SESSIONS
--
-- The Edge Function verifies the HMAC reveal PIN before calling
-- this service-role-only RPC. This transaction records a short
-- reveal-scoped session and advances delivery/opening lifecycle
-- state without storing any raw credential or access token.
-- ============================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.create_gift_reveal_session(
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
        RAISE EXCEPTION 'Gift reveal session request is invalid.';
    END IF;

    SELECT *
    INTO v_gift
    FROM public.digital_gifts g
    WHERE g.id = p_gift_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Gift is unavailable for reveal.';
    END IF;

    IF v_gift.expires_at IS NOT NULL AND v_gift.expires_at <= v_now THEN
        RAISE EXCEPTION 'Gift is unavailable for reveal.';
    END IF;

    -- A successful reveal PIN proves the recipient received the gift
    -- credentials. Only then may an activated/scheduled gift be marked
    -- delivered and opened.
    IF v_gift.status IN ('activated', 'scheduled') THEN
        IF v_gift.scheduled_delivery_at IS NOT NULL
           AND v_gift.scheduled_delivery_at > v_now
        THEN
            RAISE EXCEPTION 'Gift is not yet available for reveal.';
        END IF;

        IF v_gift.status = 'scheduled'
           AND v_gift.scheduled_delivery_at IS NULL
        THEN
            RAISE EXCEPTION 'Scheduled gift is not ready for reveal.';
        END IF;

        UPDATE public.digital_gifts
        SET
            status = 'delivered',
            delivered_at = COALESCE(delivered_at, v_now),
            updated_at = v_now
        WHERE id = p_gift_id
        RETURNING * INTO v_gift;
    END IF;

    IF v_gift.status = 'delivered' THEN
        UPDATE public.digital_gifts
        SET
            status = 'opened',
            opened_at = COALESCE(opened_at, v_now),
            updated_at = v_now
        WHERE id = p_gift_id
        RETURNING * INTO v_gift;
    ELSIF v_gift.status NOT IN (
        'opened',
        'partially_redeemed',
        'redeemed'
    ) THEN
        RAISE EXCEPTION 'Gift is unavailable for reveal.';
    END IF;

    INSERT INTO public.gift_access_sessions (
        gift_id,
        recipient_user_id,
        access_token_hash,
        session_scope,
        session_status,
        expires_at,
        metadata
    )
    VALUES (
        p_gift_id,
        p_recipient_user_id,
        p_access_token_hash,
        'reveal',
        'active',
        p_expires_at,
        pg_catalog.jsonb_build_object('source', 'recipient_reveal')
    )
    RETURNING * INTO v_session;

    INSERT INTO public.gift_access_attempts (
        gift_id,
        attempt_type,
        attempt_result,
        recipient_user_id,
        failure_reason,
        metadata
    )
    VALUES (
        p_gift_id,
        'reveal_pin',
        'successful',
        p_recipient_user_id,
        NULL,
        pg_catalog.jsonb_build_object(
            'session_scope', 'reveal',
            'session_id', v_session.id
        )
    );

    INSERT INTO public.gift_events (
        gift_id,
        event_type,
        actor_type,
        actor_user_id,
        event_visibility,
        event_source,
        description,
        metadata
    )
    VALUES (
        p_gift_id,
        'gift_revealed',
        'recipient',
        p_recipient_user_id,
        'sender_and_recipient',
        'edge_function',
        'Recipient successfully revealed the digital gift.',
        pg_catalog.jsonb_build_object(
            'session_scope', 'reveal',
            'session_id', v_session.id
        )
    );

    RETURN pg_catalog.jsonb_build_object(
        'session_id', v_session.id,
        'session_expires_at', v_session.expires_at,
        'gift_status', v_gift.status
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.create_gift_reveal_session(UUID, TEXT, TIMESTAMPTZ, UUID)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_gift_reveal_session(UUID, TEXT, TIMESTAMPTZ, UUID)
TO service_role;

DO $verification$
BEGIN
    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.create_gift_reveal_session(uuid,text,timestamp with time zone,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'anon',
        'public.create_gift_reveal_session(uuid,text,timestamp with time zone,uuid)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated',
        'public.create_gift_reveal_session(uuid,text,timestamp with time zone,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 044 verification failed: gift reveal session RPC permissions are unsafe.';
    END IF;
END;
$verification$;

COMMENT ON FUNCTION public.create_gift_reveal_session(UUID, TEXT, TIMESTAMPTZ, UUID) IS
'Creates a short-lived reveal-only recipient session after a trusted Edge Function verifies the reveal PIN. Advances eligible gifts through delivered/opened status and stores only the access-token hash.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 044
-- ============================================================
