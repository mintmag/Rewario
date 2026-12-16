
-- ============================================================
-- REWARIO
-- STAGE 9.8.8
-- GIFT EVENTS, REVEAL SECURITY AND GIFT LIFECYCLE
--
-- Migration:
-- 008_gift_events_and_reveals.sql
--
-- Establishes:
-- 1. Gift event history
-- 2. Reveal and redemption access attempts
-- 3. Secure temporary gift access sessions
-- 4. Gift lifecycle transition validation
-- 5. Automatic gift status event recording
--
-- SECURITY:
-- Recipients may access gifts without Rewario accounts.
-- Raw access tokens must never be stored in the database.
-- ============================================================


-- ============================================================
-- 1. GIFT EVENTS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.gift_events (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    gift_id UUID NOT NULL
        REFERENCES public.digital_gifts(id)
        ON DELETE RESTRICT,

    event_type TEXT NOT NULL,

    actor_type TEXT NOT NULL DEFAULT 'system',

    actor_user_id UUID
        REFERENCES auth.users(id)
        ON DELETE SET NULL,

    event_visibility TEXT NOT NULL DEFAULT 'internal',

    event_source TEXT NOT NULL DEFAULT 'system',

    description TEXT,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),


    CONSTRAINT gift_event_actor_type_valid
        CHECK (
            actor_type IN (
                'sender',
                'recipient',
                'admin',
                'staff',
                'system',
                'payment_provider',
                'merchant',
                'partner'
            )
        ),


    CONSTRAINT gift_event_visibility_valid
        CHECK (
            event_visibility IN (
                'internal',
                'sender',
                'recipient',
                'sender_and_recipient'
            )
        ),


    CONSTRAINT gift_event_source_valid
        CHECK (
            event_source IN (
                'customer_app',
                'admin_app',
                'edge_function',
                'payment_provider',
                'notification_engine',
                'merchant_portal',
                'system'
            )
        ),


    CONSTRAINT gift_event_metadata_object_valid
        CHECK (
            JSONB_TYPEOF(metadata) = 'object'
        )

);


CREATE INDEX IF NOT EXISTS
idx_gift_events_gift
ON public.gift_events (
    gift_id,
    created_at DESC
);


CREATE INDEX IF NOT EXISTS
idx_gift_events_type
ON public.gift_events (
    event_type,
    created_at DESC
);


CREATE INDEX IF NOT EXISTS
idx_gift_events_actor
ON public.gift_events (
    actor_user_id,
    created_at DESC
)
WHERE actor_user_id IS NOT NULL;


COMMENT ON TABLE public.gift_events IS
'Historical event records for Rewario digital gift creation, payment, delivery, reveal, redemption and lifecycle activities.';


COMMENT ON COLUMN public.gift_events.metadata IS
'Non-secret event information only. Never store reveal PINs, redemption secrets or raw access tokens.';


-- ============================================================
-- 2. GIFT ACCESS ATTEMPTS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.gift_access_attempts (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    gift_id UUID NOT NULL
        REFERENCES public.digital_gifts(id)
        ON DELETE RESTRICT,

    attempt_type TEXT NOT NULL,

    attempt_result TEXT NOT NULL,

    recipient_user_id UUID
        REFERENCES auth.users(id)
        ON DELETE SET NULL,

    -- Optional privacy-preserving fingerprint hashes.
    -- Never store raw IP addresses or raw device fingerprints.
    network_fingerprint_hash TEXT,

    device_fingerprint_hash TEXT,

    failure_reason TEXT,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    attempted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),


    CONSTRAINT gift_access_attempt_type_valid
        CHECK (
            attempt_type IN (
                'reveal_pin',
                'redemption_secret',
                'access_session',
                'other'
            )
        ),


    CONSTRAINT gift_access_attempt_result_valid
        CHECK (
            attempt_result IN (
                'successful',
                'failed',
                'blocked',
                'expired',
                'rate_limited'
            )
        ),


    CONSTRAINT gift_access_attempt_metadata_valid
        CHECK (
            JSONB_TYPEOF(metadata) = 'object'
        )

);


CREATE INDEX IF NOT EXISTS
idx_gift_access_attempts_gift
ON public.gift_access_attempts (
    gift_id,
    attempted_at DESC
);


CREATE INDEX IF NOT EXISTS
idx_gift_access_attempts_type_result
ON public.gift_access_attempts (
    attempt_type,
    attempt_result,
    attempted_at DESC
);


CREATE INDEX IF NOT EXISTS
idx_gift_access_attempts_network
ON public.gift_access_attempts (
    network_fingerprint_hash,
    attempted_at DESC
)
WHERE network_fingerprint_hash IS NOT NULL;


COMMENT ON TABLE public.gift_access_attempts IS
'Security history for digital gift reveal, redemption-secret and temporary access verification attempts.';


-- ============================================================
-- 3. TEMPORARY GIFT ACCESS SESSIONS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.gift_access_sessions (

    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    gift_id UUID NOT NULL
        REFERENCES public.digital_gifts(id)
        ON DELETE RESTRICT,

    recipient_user_id UUID
        REFERENCES auth.users(id)
        ON DELETE SET NULL,

    -- Store only a cryptographic hash of the original token.
    access_token_hash TEXT NOT NULL UNIQUE,

    session_scope TEXT NOT NULL,

    session_status TEXT NOT NULL DEFAULT 'active',

    expires_at TIMESTAMPTZ NOT NULL,

    last_used_at TIMESTAMPTZ,

    revoked_at TIMESTAMPTZ,

    revocation_reason TEXT,

    metadata JSONB NOT NULL DEFAULT '{}'::JSONB,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),


    CONSTRAINT gift_session_scope_valid
        CHECK (
            session_scope IN (
                'reveal',
                'redemption',
                'recipient_history'
            )
        ),


    CONSTRAINT gift_session_status_valid
        CHECK (
            session_status IN (
                'active',
                'expired',
                'revoked'
            )
        ),


    CONSTRAINT gift_session_token_hash_valid
        CHECK (
            CHAR_LENGTH(access_token_hash) >= 32
        ),


    CONSTRAINT gift_session_expiry_valid
        CHECK (
            expires_at > created_at
        ),


    CONSTRAINT gift_session_metadata_valid
        CHECK (
            JSONB_TYPEOF(metadata) = 'object'
        )

);


CREATE INDEX IF NOT EXISTS
idx_gift_access_sessions_gift
ON public.gift_access_sessions (
    gift_id,
    created_at DESC
);


CREATE INDEX IF NOT EXISTS
idx_gift_access_sessions_active
ON public.gift_access_sessions (
    session_status,
    expires_at
)
WHERE session_status = 'active';


CREATE INDEX IF NOT EXISTS
idx_gift_access_sessions_recipient
ON public.gift_access_sessions (
    recipient_user_id,
    created_at DESC
)
WHERE recipient_user_id IS NOT NULL;


COMMENT ON TABLE public.gift_access_sessions IS
'Temporary secure recipient sessions for accessing digital gift presentation and permitted gift operations.';


COMMENT ON COLUMN public.gift_access_sessions.access_token_hash IS
'Cryptographic hash of the original opaque access token. The raw token is never stored.';


COMMENT ON COLUMN public.gift_access_sessions.session_scope IS
'Limits the session to reveal, redemption or recipient history access.';


-- ============================================================
-- 4. GIFT STATUS TRANSITION VALIDATION
-- ============================================================

CREATE OR REPLACE FUNCTION
private.validate_digital_gift_status_transition()

RETURNS TRIGGER

LANGUAGE plpgsql

SET search_path = ''

AS $function$

BEGIN

    -- No change: allow unrelated gift field updates.

    IF NEW.status = OLD.status THEN
        RETURN NEW;
    END IF;


    -- --------------------------------------------------------
    -- DRAFT
    -- --------------------------------------------------------

    IF OLD.status = 'draft'
       AND NEW.status IN (
           'payment_pending',
           'cancelled'
       )
    THEN
        RETURN NEW;
    END IF;


    -- --------------------------------------------------------
    -- PAYMENT PENDING
    -- --------------------------------------------------------

    IF OLD.status = 'payment_pending'
       AND NEW.status IN (
           'paid',
           'cancelled',
           'expired'
       )
    THEN
        RETURN NEW;
    END IF;


    -- --------------------------------------------------------
    -- PAID
    -- --------------------------------------------------------

    IF OLD.status = 'paid'
       AND NEW.status IN (
           'activated',
           'refunded',
           'cancelled'
       )
    THEN
        RETURN NEW;
    END IF;


    -- --------------------------------------------------------
    -- ACTIVATED
    -- --------------------------------------------------------

    IF OLD.status = 'activated'
       AND NEW.status IN (
           'delivered',
           'scheduled',
           'refunded',
           'expired'
       )
    THEN
        RETURN NEW;
    END IF;


    -- --------------------------------------------------------
    -- SCHEDULED
    -- --------------------------------------------------------

    IF OLD.status = 'scheduled'
       AND NEW.status IN (
           'delivered',
           'refunded',
           'expired',
           'cancelled'
       )
    THEN
        RETURN NEW;
    END IF;


    -- --------------------------------------------------------
    -- DELIVERED
    -- --------------------------------------------------------

    IF OLD.status = 'delivered'
       AND NEW.status IN (
           'opened',
           'refunded',
           'expired'
       )
    THEN
        RETURN NEW;
    END IF;


    -- --------------------------------------------------------
    -- OPENED
    -- --------------------------------------------------------

    IF OLD.status = 'opened'
       AND NEW.status IN (
           'partially_redeemed',
           'redeemed',
           'refunded',
           'expired'
       )
    THEN
        RETURN NEW;
    END IF;


    -- --------------------------------------------------------
    -- PARTIALLY REDEEMED
    -- --------------------------------------------------------

    IF OLD.status = 'partially_redeemed'
       AND NEW.status IN (
           'redeemed',
           'refunded',
           'expired'
       )
    THEN
        RETURN NEW;
    END IF;


    -- --------------------------------------------------------
    -- TERMINAL STATES
    -- --------------------------------------------------------

    IF OLD.status IN (
        'redeemed',
        'refunded',
        'expired',
        'cancelled'
    )
    THEN
        RAISE EXCEPTION
            'A terminal gift status cannot be changed';
    END IF;


    -- --------------------------------------------------------
    -- REJECT INVALID TRANSITIONS
    -- --------------------------------------------------------

    RAISE EXCEPTION
        'Invalid digital gift status transition: % -> %',
        OLD.status,
        NEW.status;

END;

$function$;


REVOKE ALL ON FUNCTION
private.validate_digital_gift_status_transition()
FROM PUBLIC, anon, authenticated, service_role;


-- ============================================================
-- 5. ATTACH STATUS VALIDATION TRIGGER
-- ============================================================

CREATE TRIGGER validate_digital_gift_status_change

BEFORE UPDATE OF status

ON public.digital_gifts

FOR EACH ROW

EXECUTE FUNCTION
private.validate_digital_gift_status_transition();


-- ============================================================
-- 6. AUTOMATIC GIFT STATUS EVENT RECORDING
-- ============================================================

CREATE OR REPLACE FUNCTION
private.record_digital_gift_status_event()

RETURNS TRIGGER

LANGUAGE plpgsql

SECURITY DEFINER

SET search_path = ''

AS $function$

BEGIN

    IF TG_OP = 'INSERT' THEN

        INSERT INTO public.gift_events (
            gift_id,
            event_type,
            actor_type,
            event_visibility,
            event_source,
            description,
            metadata
        )
        VALUES (
            NEW.id,
            'gift_created',
            'system',
            'internal',
            'system',
            'Digital gift record created.',
            JSONB_BUILD_OBJECT(
                'initial_status',
                NEW.status,
                'currency_code',
                NEW.currency_code
            )
        );

        RETURN NEW;

    END IF;


    IF TG_OP = 'UPDATE'
       AND NEW.status IS DISTINCT FROM OLD.status
    THEN

        INSERT INTO public.gift_events (
            gift_id,
            event_type,
            actor_type,
            event_visibility,
            event_source,
            description,
            metadata
        )
        VALUES (
            NEW.id,
            'gift_status_changed',
            'system',
            'internal',
            'system',
            'Digital gift status changed.',
            JSONB_BUILD_OBJECT(
                'previous_status',
                OLD.status,
                'new_status',
                NEW.status
            )
        );

    END IF;


    RETURN NEW;

END;

$function$;


REVOKE ALL ON FUNCTION
private.record_digital_gift_status_event()
FROM PUBLIC, anon, authenticated;


GRANT EXECUTE ON FUNCTION
private.record_digital_gift_status_event()
TO service_role;


-- ============================================================
-- 7. ATTACH AUTOMATIC EVENT RECORDING TRIGGERS
-- ============================================================

CREATE TRIGGER record_digital_gift_creation_event

AFTER INSERT ON public.digital_gifts

FOR EACH ROW

EXECUTE FUNCTION
private.record_digital_gift_status_event();


CREATE TRIGGER record_digital_gift_status_event

AFTER UPDATE OF status ON public.digital_gifts

FOR EACH ROW

EXECUTE FUNCTION
private.record_digital_gift_status_event();


-- ============================================================
-- 8. ENABLE ROW LEVEL SECURITY
-- ============================================================

ALTER TABLE public.gift_events
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.gift_access_attempts
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.gift_access_sessions
ENABLE ROW LEVEL SECURITY;


-- ============================================================
-- 9. REMOVE DEFAULT CLIENT ACCESS
-- ============================================================

REVOKE ALL ON TABLE public.gift_events
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.gift_access_attempts
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON TABLE public.gift_access_sessions
FROM PUBLIC, anon, authenticated;


-- ============================================================
-- 10. TRUSTED BACKEND ACCESS
-- ============================================================

GRANT SELECT, INSERT
ON TABLE public.gift_events
TO service_role;


GRANT SELECT, INSERT
ON TABLE public.gift_access_attempts
TO service_role;


GRANT SELECT, INSERT, UPDATE
ON TABLE public.gift_access_sessions
TO service_role;


-- ============================================================
-- 11. SECURITY RESTRICTIONS
-- ============================================================

-- Raw reveal PINs must never be stored.
--
-- Raw redemption secrets must never be stored.
--
-- Raw temporary access tokens must never be stored.
--
-- Session verification must happen inside secure Edge Functions.
--
-- Reveal sessions must not automatically grant redemption access.
--
-- Redemption sessions must independently verify the
-- redemption secret.
--
-- Access attempts must be rate-limited by backend controls.
--
-- Expired and revoked sessions must never be accepted.
--
-- Gift event history must not be directly modified by customers.
--
-- Gift status transitions must follow the approved lifecycle.
--
-- Administrative overrides must be implemented through
-- explicitly authorised and audited backend operations.


-- ============================================================
-- END OF STAGE 9.8.8
-- ============================================================

