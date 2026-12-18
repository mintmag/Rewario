-- ============================================================
-- REWARIO
-- STAGE 9.5.26
-- MIGRATION 029
-- ATOMIC RATE LIMITING AND IDEMPOTENCY STORAGE
--
-- Internal tables are not directly exposed through PostgREST.
-- Edge Functions call narrowly scoped SECURITY DEFINER RPCs.
-- All time decisions are made by PostgreSQL.
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- 1. PRIVATE RATE-LIMIT BUCKETS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS private.rate_limit_buckets (
    bucket_key TEXT PRIMARY KEY
        CHECK (bucket_key ~ '^[A-Za-z0-9_-]{1,64}:[0-9a-f]{64}
    window_started_at TIMESTAMPTZ NOT NULL,
    request_count BIGINT NOT NULL
        CHECK (request_count > 0),
    expires_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX IF NOT EXISTS rate_limit_buckets_expiry_idx
    ON private.rate_limit_buckets (expires_at);

REVOKE ALL ON TABLE private.rate_limit_buckets
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 2. PRIVATE IDEMPOTENCY RECORDS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS private.idempotency_records (
    key_hash CHAR(64) PRIMARY KEY
        CHECK (key_hash ~ '^[0-9a-f]{64}$'),

    operation TEXT NOT NULL
        CHECK (length(operation) BETWEEN 1 AND 120),

    user_id TEXT NOT NULL
        CHECK (length(user_id) BETWEEN 1 AND 200),

    request_hash CHAR(64) NOT NULL
        CHECK (request_hash ~ '^[0-9a-f]{64}$'),

    status TEXT NOT NULL
        CHECK (status IN ('processing', 'completed', 'failed')),

    response_status SMALLINT,
    response_body JSONB,

    claim_token UUID NOT NULL,
    lease_expires_at TIMESTAMPTZ NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,

    CONSTRAINT idempotency_response_state_check CHECK (
        (status = 'completed'
            AND response_status IS NOT NULL
            AND response_status BETWEEN 200 AND 299
            AND response_body IS NOT NULL)
        OR
        (status IN ('processing', 'failed')
            AND response_status IS NULL
            AND response_body IS NULL)
    ),

    CONSTRAINT idempotency_response_size_check CHECK (
        response_body IS NULL OR pg_catalog.pg_column_size(response_body) <= 65536
    )
);

CREATE INDEX IF NOT EXISTS idempotency_records_expiry_idx
    ON private.idempotency_records (expires_at);

CREATE INDEX IF NOT EXISTS idempotency_records_processing_lease_idx
    ON private.idempotency_records (lease_expires_at)
    WHERE status = 'processing';

REVOKE ALL ON TABLE private.idempotency_records
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 3. ATOMIC FIXED-WINDOW RATE LIMIT CONSUMPTION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_consume_rate_limit(
    p_bucket_key TEXT,
    p_limit INTEGER,
    p_window_seconds INTEGER
)
RETURNS TABLE (
    allowed BOOLEAN,
    limit_value INTEGER,
    remaining INTEGER,
    reset_at_ms BIGINT,
    retry_after_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_window_start TIMESTAMPTZ;
    v_window_end TIMESTAMPTZ;
    v_count BIGINT;
BEGIN
    IF p_bucket_key IS NULL
       OR p_bucket_key !~ '^[A-Za-z0-9_-]{1,64}:[0-9a-f]{64}
        RAISE EXCEPTION 'Invalid rate-limit bucket key.';
    END IF;

    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
        RAISE EXCEPTION 'Invalid rate-limit maximum.';
    END IF;

    IF p_window_seconds IS NULL
       OR p_window_seconds < 1
       OR p_window_seconds > 2592000 THEN
        RAISE EXCEPTION 'Invalid rate-limit window.';
    END IF;

    v_window_start := pg_catalog.to_timestamp(
        pg_catalog.floor(
            extract(epoch FROM v_now) / p_window_seconds
        ) * p_window_seconds
    );

    v_window_end := v_window_start
        + pg_catalog.make_interval(secs => p_window_seconds);

    INSERT INTO private.rate_limit_buckets AS current_bucket (
        bucket_key,
        window_started_at,
        request_count,
        expires_at,
        updated_at
    )
    VALUES (
        p_bucket_key,
        v_window_start,
        1,
        v_window_end + pg_catalog.make_interval(secs => p_window_seconds),
        v_now
    )
    ON CONFLICT (bucket_key)
    DO UPDATE SET
        window_started_at = EXCLUDED.window_started_at,
        request_count = CASE
            WHEN current_bucket.window_started_at = EXCLUDED.window_started_at
                THEN current_bucket.request_count + 1
            ELSE 1
        END,
        expires_at = EXCLUDED.expires_at,
        updated_at = EXCLUDED.updated_at
    RETURNING current_bucket.request_count
    INTO v_count;

    RETURN QUERY
    SELECT
        v_count <= p_limit,
        p_limit,
        GREATEST(0, p_limit - LEAST(v_count, p_limit::BIGINT))::INTEGER,
        (extract(epoch FROM v_window_end) * 1000)::BIGINT,
        CASE
            WHEN v_count <= p_limit THEN 0
            ELSE GREATEST(
                1,
                pg_catalog.ceil(
                    extract(epoch FROM (v_window_end - v_now))
                )::INTEGER
            )
        END;
END;
$function$;


-- ------------------------------------------------------------
-- 4. ATOMIC IDEMPOTENCY CLAIM / SAFE STALE-LEASE RECOVERY
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_claim_idempotency(
    p_key_hash TEXT,
    p_operation TEXT,
    p_user_id TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_expires_at_ms BIGINT,
    p_lease_seconds INTEGER DEFAULT 300
)
RETURNS TABLE (
    acquired BOOLEAN,
    record JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_row private.idempotency_records%ROWTYPE;
    v_acquired BOOLEAN := FALSE;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_operation IS NULL OR length(p_operation) NOT BETWEEN 1 AND 120
       OR p_user_id IS NULL OR length(p_user_id) NOT BETWEEN 1 AND 200
       OR p_expires_at_ms IS NULL OR p_expires_at_ms <= 0
       OR pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0) <= v_now
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 1800 THEN
        RAISE EXCEPTION 'Invalid idempotency claim input.';
    END IF;

    INSERT INTO private.idempotency_records (
        key_hash,
        operation,
        user_id,
        request_hash,
        status,
        claim_token,
        lease_expires_at,
        expires_at
    )
    VALUES (
        p_key_hash,
        p_operation,
        p_user_id,
        p_request_hash,
        'processing',
        p_claim_token,
        v_now + pg_catalog.make_interval(secs => p_lease_seconds),
        pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
    )
    ON CONFLICT (key_hash) DO NOTHING;

    SELECT *
    INTO v_row
    FROM private.idempotency_records
    WHERE key_hash = p_key_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to load idempotency claim.';
    END IF;

    IF v_row.operation <> p_operation OR v_row.user_id <> p_user_id THEN
        -- Hash collisions or adapter misuse must fail closed.
        RAISE EXCEPTION 'Idempotency key scope mismatch.';
    END IF;

    IF v_row.request_hash = p_request_hash
       AND v_row.status = 'processing'
       AND v_row.lease_expires_at <= v_now THEN

        UPDATE private.idempotency_records
        SET claim_token = p_claim_token,
            lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
            expires_at = GREATEST(
                expires_at,
                pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
            ),
            updated_at = v_now
        WHERE key_hash = p_key_hash
        RETURNING * INTO v_row;

        v_acquired := TRUE;
    ELSIF v_row.claim_token = p_claim_token
          AND v_row.status = 'processing' THEN
        v_acquired := TRUE;
    END IF;

    RETURN QUERY
    SELECT
        v_acquired,
        pg_catalog.jsonb_build_object(
            'keyHash', v_row.key_hash,
            'operation', v_row.operation,
            'userId', v_row.user_id,
            'requestHash', v_row.request_hash,
            'status', v_row.status,
            'responseStatus', v_row.response_status,
            'responseBody', v_row.response_body,
            'claimToken', v_row.claim_token,
            'leaseExpiresAt', (extract(epoch FROM v_row.lease_expires_at) * 1000)::BIGINT,
            'createdAt', (extract(epoch FROM v_row.created_at) * 1000)::BIGINT,
            'updatedAt', (extract(epoch FROM v_row.updated_at) * 1000)::BIGINT,
            'expiresAt', (extract(epoch FROM v_row.expires_at) * 1000)::BIGINT
        );
END;
$function$;


-- ------------------------------------------------------------
-- 5. CLAIM-OWNED COMPLETION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_complete_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_response_status INTEGER,
    p_response_body JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_response_status IS NULL OR p_response_status NOT BETWEEN 200 AND 299
       OR p_response_body IS NULL
       OR pg_catalog.pg_column_size(p_response_body) > 65536 THEN
        RAISE EXCEPTION 'Invalid idempotency completion input.';
    END IF;

    UPDATE private.idempotency_records
    SET status = 'completed',
        response_status = p_response_status,
        response_body = p_response_body,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 6. CLAIM-OWNED FAILURE
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_fail_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE private.idempotency_records
    SET status = 'failed',
        response_status = NULL,
        response_body = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 7. RESTRICT TABLES AND RPC EXECUTION
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    TO service_role;

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC;

COMMENT ON TABLE private.rate_limit_buckets IS
'Private persistent fixed-window rate-limit buckets. Access only through restricted service-role RPC.';
COMMENT ON TABLE private.idempotency_records IS
'Private persistent idempotency records. Completed operations are retained and never silently reclaimed; stale processing leases can be safely reclaimed with a new claim token.';


-- ------------------------------------------------------------
-- 8. STRUCTURAL AND PRIVILEGE VERIFICATION
-- ------------------------------------------------------------

DO $verification$
BEGIN
    IF pg_catalog.to_regclass('private.rate_limit_buckets') IS NULL
       OR pg_catalog.to_regclass('private.idempotency_records') IS NULL THEN
        RAISE EXCEPTION 'Migration 029 verification failed: private storage tables are missing.';
    END IF;

    IF pg_catalog.to_regprocedure(
        'public.rewario_consume_rate_limit(text,integer,integer)'
    ) IS NULL
       OR pg_catalog.to_regprocedure(
        'public.rewario_claim_idempotency(text,text,text,text,uuid,bigint,integer)'
    ) IS NULL
       OR pg_catalog.to_regprocedure(
        'public.rewario_complete_idempotency(text,text,uuid,integer,jsonb)'
    ) IS NULL
       OR pg_catalog.to_regprocedure(
        'public.rewario_fail_idempotency(text,text,uuid)'
    ) IS NULL THEN
        RAISE EXCEPTION 'Migration 029 verification failed: one or more RPC functions are missing.';
    END IF;

    IF NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.rewario_consume_rate_limit(text,integer,integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.rewario_claim_idempotency(text,text,text,text,uuid,bigint,integer)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.rewario_complete_idempotency(text,text,uuid,integer,jsonb)',
        'EXECUTE'
    ) OR NOT pg_catalog.has_function_privilege(
        'service_role',
        'public.rewario_fail_idempotency(text,text,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 029 verification failed: service_role lacks required RPC execution privileges.';
    END IF;

    IF pg_catalog.has_function_privilege(
        'anon',
        'public.rewario_consume_rate_limit(text,integer,integer)',
        'EXECUTE'
    ) OR pg_catalog.has_function_privilege(
        'authenticated',
        'public.rewario_claim_idempotency(text,text,text,text,uuid,bigint,integer)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'Migration 029 verification failed: an untrusted role can execute restricted storage RPCs.';
    END IF;

    RAISE NOTICE 'Migration 029 structural and privilege verification passed.';
END;
$verification$;

COMMIT;

-- ============================================================
-- END OF MIGRATION 029
-- ============================================================
),
    window_started_at TIMESTAMPTZ NOT NULL,
    request_count BIGINT NOT NULL
        CHECK (request_count > 0),
    expires_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX IF NOT EXISTS rate_limit_buckets_expiry_idx
    ON private.rate_limit_buckets (expires_at);

REVOKE ALL ON TABLE private.rate_limit_buckets
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 2. PRIVATE IDEMPOTENCY RECORDS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS private.idempotency_records (
    key_hash CHAR(64) PRIMARY KEY
        CHECK (key_hash ~ '^[0-9a-f]{64}$'),

    operation TEXT NOT NULL
        CHECK (length(operation) BETWEEN 1 AND 120),

    user_id TEXT NOT NULL
        CHECK (length(user_id) BETWEEN 1 AND 200),

    request_hash CHAR(64) NOT NULL
        CHECK (request_hash ~ '^[0-9a-f]{64}$'),

    status TEXT NOT NULL
        CHECK (status IN ('processing', 'completed', 'failed')),

    response_status SMALLINT,
    response_body JSONB,

    claim_token UUID NOT NULL,
    lease_expires_at TIMESTAMPTZ NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,

    CONSTRAINT idempotency_response_state_check CHECK (
        (status = 'completed'
            AND response_status BETWEEN 200 AND 299
            AND response_body IS NOT NULL)
        OR
        (status IN ('processing', 'failed')
            AND response_status IS NULL
            AND response_body IS NULL)
    ),

    CONSTRAINT idempotency_response_size_check CHECK (
        response_body IS NULL OR pg_catalog.pg_column_size(response_body) <= 65536
    )
);

CREATE INDEX IF NOT EXISTS idempotency_records_expiry_idx
    ON private.idempotency_records (expires_at);

CREATE INDEX IF NOT EXISTS idempotency_records_processing_lease_idx
    ON private.idempotency_records (lease_expires_at)
    WHERE status = 'processing';

REVOKE ALL ON TABLE private.idempotency_records
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 3. ATOMIC FIXED-WINDOW RATE LIMIT CONSUMPTION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_consume_rate_limit(
    p_bucket_key TEXT,
    p_limit INTEGER,
    p_window_seconds INTEGER
)
RETURNS TABLE (
    allowed BOOLEAN,
    limit_value INTEGER,
    remaining INTEGER,
    reset_at_ms BIGINT,
    retry_after_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_window_start TIMESTAMPTZ;
    v_window_end TIMESTAMPTZ;
    v_count BIGINT;
BEGIN
    IF p_bucket_key IS NULL
       OR length(p_bucket_key) <> 72
       OR p_bucket_key !~ '^[a-z0-9_-]{1,8}:[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'Invalid rate-limit bucket key.';
    END IF;

    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
        RAISE EXCEPTION 'Invalid rate-limit maximum.';
    END IF;

    IF p_window_seconds IS NULL
       OR p_window_seconds < 1
       OR p_window_seconds > 2592000 THEN
        RAISE EXCEPTION 'Invalid rate-limit window.';
    END IF;

    v_window_start := pg_catalog.to_timestamp(
        pg_catalog.floor(
            extract(epoch FROM v_now) / p_window_seconds
        ) * p_window_seconds
    );

    v_window_end := v_window_start
        + pg_catalog.make_interval(secs => p_window_seconds);

    INSERT INTO private.rate_limit_buckets AS current_bucket (
        bucket_key,
        window_started_at,
        request_count,
        expires_at,
        updated_at
    )
    VALUES (
        p_bucket_key,
        v_window_start,
        1,
        v_window_end + pg_catalog.make_interval(secs => p_window_seconds),
        v_now
    )
    ON CONFLICT (bucket_key)
    DO UPDATE SET
        window_started_at = EXCLUDED.window_started_at,
        request_count = CASE
            WHEN current_bucket.window_started_at = EXCLUDED.window_started_at
                THEN current_bucket.request_count + 1
            ELSE 1
        END,
        expires_at = EXCLUDED.expires_at,
        updated_at = EXCLUDED.updated_at
    RETURNING current_bucket.request_count
    INTO v_count;

    RETURN QUERY
    SELECT
        v_count <= p_limit,
        p_limit,
        GREATEST(0, p_limit - LEAST(v_count, p_limit::BIGINT))::INTEGER,
        (extract(epoch FROM v_window_end) * 1000)::BIGINT,
        CASE
            WHEN v_count <= p_limit THEN 0
            ELSE GREATEST(
                1,
                pg_catalog.ceil(
                    extract(epoch FROM (v_window_end - v_now))
                )::INTEGER
            )
        END;
END;
$function$;


-- ------------------------------------------------------------
-- 4. ATOMIC IDEMPOTENCY CLAIM / SAFE STALE-LEASE RECOVERY
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_claim_idempotency(
    p_key_hash TEXT,
    p_operation TEXT,
    p_user_id TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_expires_at_ms BIGINT,
    p_lease_seconds INTEGER DEFAULT 300
)
RETURNS TABLE (
    acquired BOOLEAN,
    record JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_row private.idempotency_records%ROWTYPE;
    v_acquired BOOLEAN := FALSE;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_operation IS NULL OR length(p_operation) NOT BETWEEN 1 AND 120
       OR p_user_id IS NULL OR length(p_user_id) NOT BETWEEN 1 AND 200
       OR p_expires_at_ms IS NULL OR p_expires_at_ms <= 0
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 1800 THEN
        RAISE EXCEPTION 'Invalid idempotency claim input.';
    END IF;

    INSERT INTO private.idempotency_records (
        key_hash,
        operation,
        user_id,
        request_hash,
        status,
        claim_token,
        lease_expires_at,
        expires_at
    )
    VALUES (
        p_key_hash,
        p_operation,
        p_user_id,
        p_request_hash,
        'processing',
        p_claim_token,
        v_now + pg_catalog.make_interval(secs => p_lease_seconds),
        pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
    )
    ON CONFLICT (key_hash) DO NOTHING;

    SELECT *
    INTO v_row
    FROM private.idempotency_records
    WHERE key_hash = p_key_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to load idempotency claim.';
    END IF;

    IF v_row.operation <> p_operation OR v_row.user_id <> p_user_id THEN
        -- Hash collisions or adapter misuse must fail closed.
        RAISE EXCEPTION 'Idempotency key scope mismatch.';
    END IF;

    IF v_row.request_hash = p_request_hash
       AND v_row.status = 'processing'
       AND v_row.lease_expires_at <= v_now THEN

        UPDATE private.idempotency_records
        SET claim_token = p_claim_token,
            lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
            expires_at = GREATEST(
                expires_at,
                pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
            ),
            updated_at = v_now
        WHERE key_hash = p_key_hash
        RETURNING * INTO v_row;

        v_acquired := TRUE;
    ELSIF v_row.claim_token = p_claim_token
          AND v_row.status = 'processing' THEN
        v_acquired := TRUE;
    END IF;

    RETURN QUERY
    SELECT
        v_acquired,
        pg_catalog.jsonb_build_object(
            'keyHash', v_row.key_hash,
            'operation', v_row.operation,
            'userId', v_row.user_id,
            'requestHash', v_row.request_hash,
            'status', v_row.status,
            'responseStatus', v_row.response_status,
            'responseBody', v_row.response_body,
            'claimToken', v_row.claim_token,
            'leaseExpiresAt', (extract(epoch FROM v_row.lease_expires_at) * 1000)::BIGINT,
            'createdAt', (extract(epoch FROM v_row.created_at) * 1000)::BIGINT,
            'updatedAt', (extract(epoch FROM v_row.updated_at) * 1000)::BIGINT,
            'expiresAt', (extract(epoch FROM v_row.expires_at) * 1000)::BIGINT
        );
END;
$function$;


-- ------------------------------------------------------------
-- 5. CLAIM-OWNED COMPLETION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_complete_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_response_status INTEGER,
    p_response_body JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_response_status IS NULL OR p_response_status NOT BETWEEN 200 AND 299
       OR p_response_body IS NULL
       OR pg_catalog.pg_column_size(p_response_body) > 65536 THEN
        RAISE EXCEPTION 'Invalid idempotency completion input.';
    END IF;

    UPDATE private.idempotency_records
    SET status = 'completed',
        response_status = p_response_status,
        response_body = p_response_body,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 6. CLAIM-OWNED FAILURE
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_fail_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE private.idempotency_records
    SET status = 'failed',
        response_status = NULL,
        response_body = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 7. RESTRICT TABLES AND RPC EXECUTION
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    TO service_role;

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC;

COMMENT ON TABLE private.rate_limit_buckets IS
'Private persistent fixed-window rate-limit buckets. Access only through restricted service-role RPC.';
COMMENT ON TABLE private.idempotency_records IS
'Private persistent idempotency records. Completed operations are retained and never silently reclaimed; stale processing leases can be safely reclaimed with a new claim token.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 029
-- ============================================================
 THEN
        RAISE EXCEPTION 'Invalid rate-limit bucket key.';
    END IF;

    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
        RAISE EXCEPTION 'Invalid rate-limit maximum.';
    END IF;

    IF p_window_seconds IS NULL
       OR p_window_seconds < 1
       OR p_window_seconds > 2592000 THEN
        RAISE EXCEPTION 'Invalid rate-limit window.';
    END IF;

    v_window_start := pg_catalog.to_timestamp(
        pg_catalog.floor(
            extract(epoch FROM v_now) / p_window_seconds
        ) * p_window_seconds
    );

    v_window_end := v_window_start
        + pg_catalog.make_interval(secs => p_window_seconds);

    INSERT INTO private.rate_limit_buckets AS current_bucket (
        bucket_key,
        window_started_at,
        request_count,
        expires_at,
        updated_at
    )
    VALUES (
        p_bucket_key,
        v_window_start,
        1,
        v_window_end + pg_catalog.make_interval(secs => p_window_seconds),
        v_now
    )
    ON CONFLICT (bucket_key)
    DO UPDATE SET
        window_started_at = EXCLUDED.window_started_at,
        request_count = CASE
            WHEN current_bucket.window_started_at = EXCLUDED.window_started_at
                THEN current_bucket.request_count + 1
            ELSE 1
        END,
        expires_at = EXCLUDED.expires_at,
        updated_at = EXCLUDED.updated_at
    RETURNING current_bucket.request_count
    INTO v_count;

    RETURN QUERY
    SELECT
        v_count <= p_limit,
        p_limit,
        GREATEST(0, p_limit - LEAST(v_count, p_limit::BIGINT))::INTEGER,
        (extract(epoch FROM v_window_end) * 1000)::BIGINT,
        CASE
            WHEN v_count <= p_limit THEN 0
            ELSE GREATEST(
                1,
                pg_catalog.ceil(
                    extract(epoch FROM (v_window_end - v_now))
                )::INTEGER
            )
        END;
END;
$function$;


-- ------------------------------------------------------------
-- 4. ATOMIC IDEMPOTENCY CLAIM / SAFE STALE-LEASE RECOVERY
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_claim_idempotency(
    p_key_hash TEXT,
    p_operation TEXT,
    p_user_id TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_expires_at_ms BIGINT,
    p_lease_seconds INTEGER DEFAULT 300
)
RETURNS TABLE (
    acquired BOOLEAN,
    record JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_row private.idempotency_records%ROWTYPE;
    v_acquired BOOLEAN := FALSE;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_operation IS NULL OR length(p_operation) NOT BETWEEN 1 AND 120
       OR p_user_id IS NULL OR length(p_user_id) NOT BETWEEN 1 AND 200
       OR p_expires_at_ms IS NULL OR p_expires_at_ms <= 0
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 1800 THEN
        RAISE EXCEPTION 'Invalid idempotency claim input.';
    END IF;

    INSERT INTO private.idempotency_records (
        key_hash,
        operation,
        user_id,
        request_hash,
        status,
        claim_token,
        lease_expires_at,
        expires_at
    )
    VALUES (
        p_key_hash,
        p_operation,
        p_user_id,
        p_request_hash,
        'processing',
        p_claim_token,
        v_now + pg_catalog.make_interval(secs => p_lease_seconds),
        pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
    )
    ON CONFLICT (key_hash) DO NOTHING;

    SELECT *
    INTO v_row
    FROM private.idempotency_records
    WHERE key_hash = p_key_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to load idempotency claim.';
    END IF;

    IF v_row.operation <> p_operation OR v_row.user_id <> p_user_id THEN
        -- Hash collisions or adapter misuse must fail closed.
        RAISE EXCEPTION 'Idempotency key scope mismatch.';
    END IF;

    IF v_row.request_hash = p_request_hash
       AND v_row.status = 'processing'
       AND v_row.lease_expires_at <= v_now THEN

        UPDATE private.idempotency_records
        SET claim_token = p_claim_token,
            lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
            expires_at = GREATEST(
                expires_at,
                pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
            ),
            updated_at = v_now
        WHERE key_hash = p_key_hash
        RETURNING * INTO v_row;

        v_acquired := TRUE;
    ELSIF v_row.claim_token = p_claim_token
          AND v_row.status = 'processing' THEN
        v_acquired := TRUE;
    END IF;

    RETURN QUERY
    SELECT
        v_acquired,
        pg_catalog.jsonb_build_object(
            'keyHash', v_row.key_hash,
            'operation', v_row.operation,
            'userId', v_row.user_id,
            'requestHash', v_row.request_hash,
            'status', v_row.status,
            'responseStatus', v_row.response_status,
            'responseBody', v_row.response_body,
            'claimToken', v_row.claim_token,
            'leaseExpiresAt', (extract(epoch FROM v_row.lease_expires_at) * 1000)::BIGINT,
            'createdAt', (extract(epoch FROM v_row.created_at) * 1000)::BIGINT,
            'updatedAt', (extract(epoch FROM v_row.updated_at) * 1000)::BIGINT,
            'expiresAt', (extract(epoch FROM v_row.expires_at) * 1000)::BIGINT
        );
END;
$function$;


-- ------------------------------------------------------------
-- 5. CLAIM-OWNED COMPLETION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_complete_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_response_status INTEGER,
    p_response_body JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_response_status IS NULL OR p_response_status NOT BETWEEN 200 AND 299
       OR p_response_body IS NULL
       OR pg_catalog.pg_column_size(p_response_body) > 65536 THEN
        RAISE EXCEPTION 'Invalid idempotency completion input.';
    END IF;

    UPDATE private.idempotency_records
    SET status = 'completed',
        response_status = p_response_status,
        response_body = p_response_body,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 6. CLAIM-OWNED FAILURE
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_fail_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE private.idempotency_records
    SET status = 'failed',
        response_status = NULL,
        response_body = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 7. RESTRICT TABLES AND RPC EXECUTION
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    TO service_role;

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC;

COMMENT ON TABLE private.rate_limit_buckets IS
'Private persistent fixed-window rate-limit buckets. Access only through restricted service-role RPC.';
COMMENT ON TABLE private.idempotency_records IS
'Private persistent idempotency records. Completed operations are retained and never silently reclaimed; stale processing leases can be safely reclaimed with a new claim token.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 029
-- ============================================================
),
    window_started_at TIMESTAMPTZ NOT NULL,
    request_count BIGINT NOT NULL
        CHECK (request_count > 0),
    expires_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX IF NOT EXISTS rate_limit_buckets_expiry_idx
    ON private.rate_limit_buckets (expires_at);

REVOKE ALL ON TABLE private.rate_limit_buckets
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 2. PRIVATE IDEMPOTENCY RECORDS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS private.idempotency_records (
    key_hash CHAR(64) PRIMARY KEY
        CHECK (key_hash ~ '^[0-9a-f]{64}$'),

    operation TEXT NOT NULL
        CHECK (length(operation) BETWEEN 1 AND 120),

    user_id TEXT NOT NULL
        CHECK (length(user_id) BETWEEN 1 AND 200),

    request_hash CHAR(64) NOT NULL
        CHECK (request_hash ~ '^[0-9a-f]{64}$'),

    status TEXT NOT NULL
        CHECK (status IN ('processing', 'completed', 'failed')),

    response_status SMALLINT,
    response_body JSONB,

    claim_token UUID NOT NULL,
    lease_expires_at TIMESTAMPTZ NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,

    CONSTRAINT idempotency_response_state_check CHECK (
        (status = 'completed'
            AND response_status BETWEEN 200 AND 299
            AND response_body IS NOT NULL)
        OR
        (status IN ('processing', 'failed')
            AND response_status IS NULL
            AND response_body IS NULL)
    ),

    CONSTRAINT idempotency_response_size_check CHECK (
        response_body IS NULL OR pg_catalog.pg_column_size(response_body) <= 65536
    )
);

CREATE INDEX IF NOT EXISTS idempotency_records_expiry_idx
    ON private.idempotency_records (expires_at);

CREATE INDEX IF NOT EXISTS idempotency_records_processing_lease_idx
    ON private.idempotency_records (lease_expires_at)
    WHERE status = 'processing';

REVOKE ALL ON TABLE private.idempotency_records
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 3. ATOMIC FIXED-WINDOW RATE LIMIT CONSUMPTION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_consume_rate_limit(
    p_bucket_key TEXT,
    p_limit INTEGER,
    p_window_seconds INTEGER
)
RETURNS TABLE (
    allowed BOOLEAN,
    limit_value INTEGER,
    remaining INTEGER,
    reset_at_ms BIGINT,
    retry_after_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_window_start TIMESTAMPTZ;
    v_window_end TIMESTAMPTZ;
    v_count BIGINT;
BEGIN
    IF p_bucket_key IS NULL
       OR length(p_bucket_key) <> 72
       OR p_bucket_key !~ '^[a-z0-9_-]{1,8}:[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'Invalid rate-limit bucket key.';
    END IF;

    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
        RAISE EXCEPTION 'Invalid rate-limit maximum.';
    END IF;

    IF p_window_seconds IS NULL
       OR p_window_seconds < 1
       OR p_window_seconds > 2592000 THEN
        RAISE EXCEPTION 'Invalid rate-limit window.';
    END IF;

    v_window_start := pg_catalog.to_timestamp(
        pg_catalog.floor(
            extract(epoch FROM v_now) / p_window_seconds
        ) * p_window_seconds
    );

    v_window_end := v_window_start
        + pg_catalog.make_interval(secs => p_window_seconds);

    INSERT INTO private.rate_limit_buckets AS current_bucket (
        bucket_key,
        window_started_at,
        request_count,
        expires_at,
        updated_at
    )
    VALUES (
        p_bucket_key,
        v_window_start,
        1,
        v_window_end + pg_catalog.make_interval(secs => p_window_seconds),
        v_now
    )
    ON CONFLICT (bucket_key)
    DO UPDATE SET
        window_started_at = EXCLUDED.window_started_at,
        request_count = CASE
            WHEN current_bucket.window_started_at = EXCLUDED.window_started_at
                THEN current_bucket.request_count + 1
            ELSE 1
        END,
        expires_at = EXCLUDED.expires_at,
        updated_at = EXCLUDED.updated_at
    RETURNING current_bucket.request_count
    INTO v_count;

    RETURN QUERY
    SELECT
        v_count <= p_limit,
        p_limit,
        GREATEST(0, p_limit - LEAST(v_count, p_limit::BIGINT))::INTEGER,
        (extract(epoch FROM v_window_end) * 1000)::BIGINT,
        CASE
            WHEN v_count <= p_limit THEN 0
            ELSE GREATEST(
                1,
                pg_catalog.ceil(
                    extract(epoch FROM (v_window_end - v_now))
                )::INTEGER
            )
        END;
END;
$function$;


-- ------------------------------------------------------------
-- 4. ATOMIC IDEMPOTENCY CLAIM / SAFE STALE-LEASE RECOVERY
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_claim_idempotency(
    p_key_hash TEXT,
    p_operation TEXT,
    p_user_id TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_expires_at_ms BIGINT,
    p_lease_seconds INTEGER DEFAULT 300
)
RETURNS TABLE (
    acquired BOOLEAN,
    record JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_row private.idempotency_records%ROWTYPE;
    v_acquired BOOLEAN := FALSE;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_operation IS NULL OR length(p_operation) NOT BETWEEN 1 AND 120
       OR p_user_id IS NULL OR length(p_user_id) NOT BETWEEN 1 AND 200
       OR p_expires_at_ms IS NULL OR p_expires_at_ms <= 0
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 1800 THEN
        RAISE EXCEPTION 'Invalid idempotency claim input.';
    END IF;

    INSERT INTO private.idempotency_records (
        key_hash,
        operation,
        user_id,
        request_hash,
        status,
        claim_token,
        lease_expires_at,
        expires_at
    )
    VALUES (
        p_key_hash,
        p_operation,
        p_user_id,
        p_request_hash,
        'processing',
        p_claim_token,
        v_now + pg_catalog.make_interval(secs => p_lease_seconds),
        pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
    )
    ON CONFLICT (key_hash) DO NOTHING;

    SELECT *
    INTO v_row
    FROM private.idempotency_records
    WHERE key_hash = p_key_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to load idempotency claim.';
    END IF;

    IF v_row.operation <> p_operation OR v_row.user_id <> p_user_id THEN
        -- Hash collisions or adapter misuse must fail closed.
        RAISE EXCEPTION 'Idempotency key scope mismatch.';
    END IF;

    IF v_row.request_hash = p_request_hash
       AND v_row.status = 'processing'
       AND v_row.lease_expires_at <= v_now THEN

        UPDATE private.idempotency_records
        SET claim_token = p_claim_token,
            lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
            expires_at = GREATEST(
                expires_at,
                pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
            ),
            updated_at = v_now
        WHERE key_hash = p_key_hash
        RETURNING * INTO v_row;

        v_acquired := TRUE;
    ELSIF v_row.claim_token = p_claim_token
          AND v_row.status = 'processing' THEN
        v_acquired := TRUE;
    END IF;

    RETURN QUERY
    SELECT
        v_acquired,
        pg_catalog.jsonb_build_object(
            'keyHash', v_row.key_hash,
            'operation', v_row.operation,
            'userId', v_row.user_id,
            'requestHash', v_row.request_hash,
            'status', v_row.status,
            'responseStatus', v_row.response_status,
            'responseBody', v_row.response_body,
            'claimToken', v_row.claim_token,
            'leaseExpiresAt', (extract(epoch FROM v_row.lease_expires_at) * 1000)::BIGINT,
            'createdAt', (extract(epoch FROM v_row.created_at) * 1000)::BIGINT,
            'updatedAt', (extract(epoch FROM v_row.updated_at) * 1000)::BIGINT,
            'expiresAt', (extract(epoch FROM v_row.expires_at) * 1000)::BIGINT
        );
END;
$function$;


-- ------------------------------------------------------------
-- 5. CLAIM-OWNED COMPLETION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_complete_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_response_status INTEGER,
    p_response_body JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_response_status IS NULL OR p_response_status NOT BETWEEN 200 AND 299
       OR p_response_body IS NULL
       OR pg_catalog.pg_column_size(p_response_body) > 65536 THEN
        RAISE EXCEPTION 'Invalid idempotency completion input.';
    END IF;

    UPDATE private.idempotency_records
    SET status = 'completed',
        response_status = p_response_status,
        response_body = p_response_body,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 6. CLAIM-OWNED FAILURE
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_fail_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE private.idempotency_records
    SET status = 'failed',
        response_status = NULL,
        response_body = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 7. RESTRICT TABLES AND RPC EXECUTION
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    TO service_role;

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC;

COMMENT ON TABLE private.rate_limit_buckets IS
'Private persistent fixed-window rate-limit buckets. Access only through restricted service-role RPC.';
COMMENT ON TABLE private.idempotency_records IS
'Private persistent idempotency records. Completed operations are retained and never silently reclaimed; stale processing leases can be safely reclaimed with a new claim token.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 029
-- ============================================================
),
    window_started_at TIMESTAMPTZ NOT NULL,
    request_count BIGINT NOT NULL
        CHECK (request_count > 0),
    expires_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX IF NOT EXISTS rate_limit_buckets_expiry_idx
    ON private.rate_limit_buckets (expires_at);

REVOKE ALL ON TABLE private.rate_limit_buckets
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 2. PRIVATE IDEMPOTENCY RECORDS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS private.idempotency_records (
    key_hash CHAR(64) PRIMARY KEY
        CHECK (key_hash ~ '^[0-9a-f]{64}$'),

    operation TEXT NOT NULL
        CHECK (length(operation) BETWEEN 1 AND 120),

    user_id TEXT NOT NULL
        CHECK (length(user_id) BETWEEN 1 AND 200),

    request_hash CHAR(64) NOT NULL
        CHECK (request_hash ~ '^[0-9a-f]{64}$'),

    status TEXT NOT NULL
        CHECK (status IN ('processing', 'completed', 'failed')),

    response_status SMALLINT,
    response_body JSONB,

    claim_token UUID NOT NULL,
    lease_expires_at TIMESTAMPTZ NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,

    CONSTRAINT idempotency_response_state_check CHECK (
        (status = 'completed'
            AND response_status BETWEEN 200 AND 299
            AND response_body IS NOT NULL)
        OR
        (status IN ('processing', 'failed')
            AND response_status IS NULL
            AND response_body IS NULL)
    ),

    CONSTRAINT idempotency_response_size_check CHECK (
        response_body IS NULL OR pg_catalog.pg_column_size(response_body) <= 65536
    )
);

CREATE INDEX IF NOT EXISTS idempotency_records_expiry_idx
    ON private.idempotency_records (expires_at);

CREATE INDEX IF NOT EXISTS idempotency_records_processing_lease_idx
    ON private.idempotency_records (lease_expires_at)
    WHERE status = 'processing';

REVOKE ALL ON TABLE private.idempotency_records
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 3. ATOMIC FIXED-WINDOW RATE LIMIT CONSUMPTION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_consume_rate_limit(
    p_bucket_key TEXT,
    p_limit INTEGER,
    p_window_seconds INTEGER
)
RETURNS TABLE (
    allowed BOOLEAN,
    limit_value INTEGER,
    remaining INTEGER,
    reset_at_ms BIGINT,
    retry_after_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_window_start TIMESTAMPTZ;
    v_window_end TIMESTAMPTZ;
    v_count BIGINT;
BEGIN
    IF p_bucket_key IS NULL
       OR p_bucket_key !~ '^[A-Za-z0-9_-]{1,64}:[0-9a-f]{64} THEN
        RAISE EXCEPTION 'Invalid rate-limit bucket key.';
    END IF;

    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
        RAISE EXCEPTION 'Invalid rate-limit maximum.';
    END IF;

    IF p_window_seconds IS NULL
       OR p_window_seconds < 1
       OR p_window_seconds > 2592000 THEN
        RAISE EXCEPTION 'Invalid rate-limit window.';
    END IF;

    v_window_start := pg_catalog.to_timestamp(
        pg_catalog.floor(
            extract(epoch FROM v_now) / p_window_seconds
        ) * p_window_seconds
    );

    v_window_end := v_window_start
        + pg_catalog.make_interval(secs => p_window_seconds);

    INSERT INTO private.rate_limit_buckets AS current_bucket (
        bucket_key,
        window_started_at,
        request_count,
        expires_at,
        updated_at
    )
    VALUES (
        p_bucket_key,
        v_window_start,
        1,
        v_window_end + pg_catalog.make_interval(secs => p_window_seconds),
        v_now
    )
    ON CONFLICT (bucket_key)
    DO UPDATE SET
        window_started_at = EXCLUDED.window_started_at,
        request_count = CASE
            WHEN current_bucket.window_started_at = EXCLUDED.window_started_at
                THEN current_bucket.request_count + 1
            ELSE 1
        END,
        expires_at = EXCLUDED.expires_at,
        updated_at = EXCLUDED.updated_at
    RETURNING current_bucket.request_count
    INTO v_count;

    RETURN QUERY
    SELECT
        v_count <= p_limit,
        p_limit,
        GREATEST(0, p_limit - LEAST(v_count, p_limit::BIGINT))::INTEGER,
        (extract(epoch FROM v_window_end) * 1000)::BIGINT,
        CASE
            WHEN v_count <= p_limit THEN 0
            ELSE GREATEST(
                1,
                pg_catalog.ceil(
                    extract(epoch FROM (v_window_end - v_now))
                )::INTEGER
            )
        END;
END;
$function$;


-- ------------------------------------------------------------
-- 4. ATOMIC IDEMPOTENCY CLAIM / SAFE STALE-LEASE RECOVERY
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_claim_idempotency(
    p_key_hash TEXT,
    p_operation TEXT,
    p_user_id TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_expires_at_ms BIGINT,
    p_lease_seconds INTEGER DEFAULT 300
)
RETURNS TABLE (
    acquired BOOLEAN,
    record JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_row private.idempotency_records%ROWTYPE;
    v_acquired BOOLEAN := FALSE;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_operation IS NULL OR length(p_operation) NOT BETWEEN 1 AND 120
       OR p_user_id IS NULL OR length(p_user_id) NOT BETWEEN 1 AND 200
       OR p_expires_at_ms IS NULL OR p_expires_at_ms <= 0
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 1800 THEN
        RAISE EXCEPTION 'Invalid idempotency claim input.';
    END IF;

    INSERT INTO private.idempotency_records (
        key_hash,
        operation,
        user_id,
        request_hash,
        status,
        claim_token,
        lease_expires_at,
        expires_at
    )
    VALUES (
        p_key_hash,
        p_operation,
        p_user_id,
        p_request_hash,
        'processing',
        p_claim_token,
        v_now + pg_catalog.make_interval(secs => p_lease_seconds),
        pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
    )
    ON CONFLICT (key_hash) DO NOTHING;

    SELECT *
    INTO v_row
    FROM private.idempotency_records
    WHERE key_hash = p_key_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to load idempotency claim.';
    END IF;

    IF v_row.operation <> p_operation OR v_row.user_id <> p_user_id THEN
        -- Hash collisions or adapter misuse must fail closed.
        RAISE EXCEPTION 'Idempotency key scope mismatch.';
    END IF;

    IF v_row.request_hash = p_request_hash
       AND v_row.status = 'processing'
       AND v_row.lease_expires_at <= v_now THEN

        UPDATE private.idempotency_records
        SET claim_token = p_claim_token,
            lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
            expires_at = GREATEST(
                expires_at,
                pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
            ),
            updated_at = v_now
        WHERE key_hash = p_key_hash
        RETURNING * INTO v_row;

        v_acquired := TRUE;
    ELSIF v_row.claim_token = p_claim_token
          AND v_row.status = 'processing' THEN
        v_acquired := TRUE;
    END IF;

    RETURN QUERY
    SELECT
        v_acquired,
        pg_catalog.jsonb_build_object(
            'keyHash', v_row.key_hash,
            'operation', v_row.operation,
            'userId', v_row.user_id,
            'requestHash', v_row.request_hash,
            'status', v_row.status,
            'responseStatus', v_row.response_status,
            'responseBody', v_row.response_body,
            'claimToken', v_row.claim_token,
            'leaseExpiresAt', (extract(epoch FROM v_row.lease_expires_at) * 1000)::BIGINT,
            'createdAt', (extract(epoch FROM v_row.created_at) * 1000)::BIGINT,
            'updatedAt', (extract(epoch FROM v_row.updated_at) * 1000)::BIGINT,
            'expiresAt', (extract(epoch FROM v_row.expires_at) * 1000)::BIGINT
        );
END;
$function$;


-- ------------------------------------------------------------
-- 5. CLAIM-OWNED COMPLETION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_complete_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_response_status INTEGER,
    p_response_body JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_response_status IS NULL OR p_response_status NOT BETWEEN 200 AND 299
       OR p_response_body IS NULL
       OR pg_catalog.pg_column_size(p_response_body) > 65536 THEN
        RAISE EXCEPTION 'Invalid idempotency completion input.';
    END IF;

    UPDATE private.idempotency_records
    SET status = 'completed',
        response_status = p_response_status,
        response_body = p_response_body,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 6. CLAIM-OWNED FAILURE
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_fail_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE private.idempotency_records
    SET status = 'failed',
        response_status = NULL,
        response_body = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 7. RESTRICT TABLES AND RPC EXECUTION
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    TO service_role;

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC;

COMMENT ON TABLE private.rate_limit_buckets IS
'Private persistent fixed-window rate-limit buckets. Access only through restricted service-role RPC.';
COMMENT ON TABLE private.idempotency_records IS
'Private persistent idempotency records. Completed operations are retained and never silently reclaimed; stale processing leases can be safely reclaimed with a new claim token.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 029
-- ============================================================
),
    window_started_at TIMESTAMPTZ NOT NULL,
    request_count BIGINT NOT NULL
        CHECK (request_count > 0),
    expires_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX IF NOT EXISTS rate_limit_buckets_expiry_idx
    ON private.rate_limit_buckets (expires_at);

REVOKE ALL ON TABLE private.rate_limit_buckets
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 2. PRIVATE IDEMPOTENCY RECORDS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS private.idempotency_records (
    key_hash CHAR(64) PRIMARY KEY
        CHECK (key_hash ~ '^[0-9a-f]{64}$'),

    operation TEXT NOT NULL
        CHECK (length(operation) BETWEEN 1 AND 120),

    user_id TEXT NOT NULL
        CHECK (length(user_id) BETWEEN 1 AND 200),

    request_hash CHAR(64) NOT NULL
        CHECK (request_hash ~ '^[0-9a-f]{64}$'),

    status TEXT NOT NULL
        CHECK (status IN ('processing', 'completed', 'failed')),

    response_status SMALLINT,
    response_body JSONB,

    claim_token UUID NOT NULL,
    lease_expires_at TIMESTAMPTZ NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,

    CONSTRAINT idempotency_response_state_check CHECK (
        (status = 'completed'
            AND response_status BETWEEN 200 AND 299
            AND response_body IS NOT NULL)
        OR
        (status IN ('processing', 'failed')
            AND response_status IS NULL
            AND response_body IS NULL)
    ),

    CONSTRAINT idempotency_response_size_check CHECK (
        response_body IS NULL OR pg_catalog.pg_column_size(response_body) <= 65536
    )
);

CREATE INDEX IF NOT EXISTS idempotency_records_expiry_idx
    ON private.idempotency_records (expires_at);

CREATE INDEX IF NOT EXISTS idempotency_records_processing_lease_idx
    ON private.idempotency_records (lease_expires_at)
    WHERE status = 'processing';

REVOKE ALL ON TABLE private.idempotency_records
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 3. ATOMIC FIXED-WINDOW RATE LIMIT CONSUMPTION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_consume_rate_limit(
    p_bucket_key TEXT,
    p_limit INTEGER,
    p_window_seconds INTEGER
)
RETURNS TABLE (
    allowed BOOLEAN,
    limit_value INTEGER,
    remaining INTEGER,
    reset_at_ms BIGINT,
    retry_after_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_window_start TIMESTAMPTZ;
    v_window_end TIMESTAMPTZ;
    v_count BIGINT;
BEGIN
    IF p_bucket_key IS NULL
       OR length(p_bucket_key) <> 72
       OR p_bucket_key !~ '^[a-z0-9_-]{1,8}:[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'Invalid rate-limit bucket key.';
    END IF;

    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
        RAISE EXCEPTION 'Invalid rate-limit maximum.';
    END IF;

    IF p_window_seconds IS NULL
       OR p_window_seconds < 1
       OR p_window_seconds > 2592000 THEN
        RAISE EXCEPTION 'Invalid rate-limit window.';
    END IF;

    v_window_start := pg_catalog.to_timestamp(
        pg_catalog.floor(
            extract(epoch FROM v_now) / p_window_seconds
        ) * p_window_seconds
    );

    v_window_end := v_window_start
        + pg_catalog.make_interval(secs => p_window_seconds);

    INSERT INTO private.rate_limit_buckets AS current_bucket (
        bucket_key,
        window_started_at,
        request_count,
        expires_at,
        updated_at
    )
    VALUES (
        p_bucket_key,
        v_window_start,
        1,
        v_window_end + pg_catalog.make_interval(secs => p_window_seconds),
        v_now
    )
    ON CONFLICT (bucket_key)
    DO UPDATE SET
        window_started_at = EXCLUDED.window_started_at,
        request_count = CASE
            WHEN current_bucket.window_started_at = EXCLUDED.window_started_at
                THEN current_bucket.request_count + 1
            ELSE 1
        END,
        expires_at = EXCLUDED.expires_at,
        updated_at = EXCLUDED.updated_at
    RETURNING current_bucket.request_count
    INTO v_count;

    RETURN QUERY
    SELECT
        v_count <= p_limit,
        p_limit,
        GREATEST(0, p_limit - LEAST(v_count, p_limit::BIGINT))::INTEGER,
        (extract(epoch FROM v_window_end) * 1000)::BIGINT,
        CASE
            WHEN v_count <= p_limit THEN 0
            ELSE GREATEST(
                1,
                pg_catalog.ceil(
                    extract(epoch FROM (v_window_end - v_now))
                )::INTEGER
            )
        END;
END;
$function$;


-- ------------------------------------------------------------
-- 4. ATOMIC IDEMPOTENCY CLAIM / SAFE STALE-LEASE RECOVERY
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_claim_idempotency(
    p_key_hash TEXT,
    p_operation TEXT,
    p_user_id TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_expires_at_ms BIGINT,
    p_lease_seconds INTEGER DEFAULT 300
)
RETURNS TABLE (
    acquired BOOLEAN,
    record JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_row private.idempotency_records%ROWTYPE;
    v_acquired BOOLEAN := FALSE;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_operation IS NULL OR length(p_operation) NOT BETWEEN 1 AND 120
       OR p_user_id IS NULL OR length(p_user_id) NOT BETWEEN 1 AND 200
       OR p_expires_at_ms IS NULL OR p_expires_at_ms <= 0
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 1800 THEN
        RAISE EXCEPTION 'Invalid idempotency claim input.';
    END IF;

    INSERT INTO private.idempotency_records (
        key_hash,
        operation,
        user_id,
        request_hash,
        status,
        claim_token,
        lease_expires_at,
        expires_at
    )
    VALUES (
        p_key_hash,
        p_operation,
        p_user_id,
        p_request_hash,
        'processing',
        p_claim_token,
        v_now + pg_catalog.make_interval(secs => p_lease_seconds),
        pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
    )
    ON CONFLICT (key_hash) DO NOTHING;

    SELECT *
    INTO v_row
    FROM private.idempotency_records
    WHERE key_hash = p_key_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to load idempotency claim.';
    END IF;

    IF v_row.operation <> p_operation OR v_row.user_id <> p_user_id THEN
        -- Hash collisions or adapter misuse must fail closed.
        RAISE EXCEPTION 'Idempotency key scope mismatch.';
    END IF;

    IF v_row.request_hash = p_request_hash
       AND v_row.status = 'processing'
       AND v_row.lease_expires_at <= v_now THEN

        UPDATE private.idempotency_records
        SET claim_token = p_claim_token,
            lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
            expires_at = GREATEST(
                expires_at,
                pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
            ),
            updated_at = v_now
        WHERE key_hash = p_key_hash
        RETURNING * INTO v_row;

        v_acquired := TRUE;
    ELSIF v_row.claim_token = p_claim_token
          AND v_row.status = 'processing' THEN
        v_acquired := TRUE;
    END IF;

    RETURN QUERY
    SELECT
        v_acquired,
        pg_catalog.jsonb_build_object(
            'keyHash', v_row.key_hash,
            'operation', v_row.operation,
            'userId', v_row.user_id,
            'requestHash', v_row.request_hash,
            'status', v_row.status,
            'responseStatus', v_row.response_status,
            'responseBody', v_row.response_body,
            'claimToken', v_row.claim_token,
            'leaseExpiresAt', (extract(epoch FROM v_row.lease_expires_at) * 1000)::BIGINT,
            'createdAt', (extract(epoch FROM v_row.created_at) * 1000)::BIGINT,
            'updatedAt', (extract(epoch FROM v_row.updated_at) * 1000)::BIGINT,
            'expiresAt', (extract(epoch FROM v_row.expires_at) * 1000)::BIGINT
        );
END;
$function$;


-- ------------------------------------------------------------
-- 5. CLAIM-OWNED COMPLETION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_complete_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_response_status INTEGER,
    p_response_body JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_response_status IS NULL OR p_response_status NOT BETWEEN 200 AND 299
       OR p_response_body IS NULL
       OR pg_catalog.pg_column_size(p_response_body) > 65536 THEN
        RAISE EXCEPTION 'Invalid idempotency completion input.';
    END IF;

    UPDATE private.idempotency_records
    SET status = 'completed',
        response_status = p_response_status,
        response_body = p_response_body,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 6. CLAIM-OWNED FAILURE
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_fail_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE private.idempotency_records
    SET status = 'failed',
        response_status = NULL,
        response_body = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 7. RESTRICT TABLES AND RPC EXECUTION
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    TO service_role;

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC;

COMMENT ON TABLE private.rate_limit_buckets IS
'Private persistent fixed-window rate-limit buckets. Access only through restricted service-role RPC.';
COMMENT ON TABLE private.idempotency_records IS
'Private persistent idempotency records. Completed operations are retained and never silently reclaimed; stale processing leases can be safely reclaimed with a new claim token.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 029
-- ============================================================
 THEN
        RAISE EXCEPTION 'Invalid rate-limit bucket key.';
    END IF;

    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
        RAISE EXCEPTION 'Invalid rate-limit maximum.';
    END IF;

    IF p_window_seconds IS NULL
       OR p_window_seconds < 1
       OR p_window_seconds > 2592000 THEN
        RAISE EXCEPTION 'Invalid rate-limit window.';
    END IF;

    v_window_start := pg_catalog.to_timestamp(
        pg_catalog.floor(
            extract(epoch FROM v_now) / p_window_seconds
        ) * p_window_seconds
    );

    v_window_end := v_window_start
        + pg_catalog.make_interval(secs => p_window_seconds);

    INSERT INTO private.rate_limit_buckets AS current_bucket (
        bucket_key,
        window_started_at,
        request_count,
        expires_at,
        updated_at
    )
    VALUES (
        p_bucket_key,
        v_window_start,
        1,
        v_window_end + pg_catalog.make_interval(secs => p_window_seconds),
        v_now
    )
    ON CONFLICT (bucket_key)
    DO UPDATE SET
        window_started_at = EXCLUDED.window_started_at,
        request_count = CASE
            WHEN current_bucket.window_started_at = EXCLUDED.window_started_at
                THEN current_bucket.request_count + 1
            ELSE 1
        END,
        expires_at = EXCLUDED.expires_at,
        updated_at = EXCLUDED.updated_at
    RETURNING current_bucket.request_count
    INTO v_count;

    RETURN QUERY
    SELECT
        v_count <= p_limit,
        p_limit,
        GREATEST(0, p_limit - LEAST(v_count, p_limit::BIGINT))::INTEGER,
        (extract(epoch FROM v_window_end) * 1000)::BIGINT,
        CASE
            WHEN v_count <= p_limit THEN 0
            ELSE GREATEST(
                1,
                pg_catalog.ceil(
                    extract(epoch FROM (v_window_end - v_now))
                )::INTEGER
            )
        END;
END;
$function$;


-- ------------------------------------------------------------
-- 4. ATOMIC IDEMPOTENCY CLAIM / SAFE STALE-LEASE RECOVERY
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_claim_idempotency(
    p_key_hash TEXT,
    p_operation TEXT,
    p_user_id TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_expires_at_ms BIGINT,
    p_lease_seconds INTEGER DEFAULT 300
)
RETURNS TABLE (
    acquired BOOLEAN,
    record JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_row private.idempotency_records%ROWTYPE;
    v_acquired BOOLEAN := FALSE;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_operation IS NULL OR length(p_operation) NOT BETWEEN 1 AND 120
       OR p_user_id IS NULL OR length(p_user_id) NOT BETWEEN 1 AND 200
       OR p_expires_at_ms IS NULL OR p_expires_at_ms <= 0
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 1800 THEN
        RAISE EXCEPTION 'Invalid idempotency claim input.';
    END IF;

    INSERT INTO private.idempotency_records (
        key_hash,
        operation,
        user_id,
        request_hash,
        status,
        claim_token,
        lease_expires_at,
        expires_at
    )
    VALUES (
        p_key_hash,
        p_operation,
        p_user_id,
        p_request_hash,
        'processing',
        p_claim_token,
        v_now + pg_catalog.make_interval(secs => p_lease_seconds),
        pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
    )
    ON CONFLICT (key_hash) DO NOTHING;

    SELECT *
    INTO v_row
    FROM private.idempotency_records
    WHERE key_hash = p_key_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to load idempotency claim.';
    END IF;

    IF v_row.operation <> p_operation OR v_row.user_id <> p_user_id THEN
        -- Hash collisions or adapter misuse must fail closed.
        RAISE EXCEPTION 'Idempotency key scope mismatch.';
    END IF;

    IF v_row.request_hash = p_request_hash
       AND v_row.status = 'processing'
       AND v_row.lease_expires_at <= v_now THEN

        UPDATE private.idempotency_records
        SET claim_token = p_claim_token,
            lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
            expires_at = GREATEST(
                expires_at,
                pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
            ),
            updated_at = v_now
        WHERE key_hash = p_key_hash
        RETURNING * INTO v_row;

        v_acquired := TRUE;
    ELSIF v_row.claim_token = p_claim_token
          AND v_row.status = 'processing' THEN
        v_acquired := TRUE;
    END IF;

    RETURN QUERY
    SELECT
        v_acquired,
        pg_catalog.jsonb_build_object(
            'keyHash', v_row.key_hash,
            'operation', v_row.operation,
            'userId', v_row.user_id,
            'requestHash', v_row.request_hash,
            'status', v_row.status,
            'responseStatus', v_row.response_status,
            'responseBody', v_row.response_body,
            'claimToken', v_row.claim_token,
            'leaseExpiresAt', (extract(epoch FROM v_row.lease_expires_at) * 1000)::BIGINT,
            'createdAt', (extract(epoch FROM v_row.created_at) * 1000)::BIGINT,
            'updatedAt', (extract(epoch FROM v_row.updated_at) * 1000)::BIGINT,
            'expiresAt', (extract(epoch FROM v_row.expires_at) * 1000)::BIGINT
        );
END;
$function$;


-- ------------------------------------------------------------
-- 5. CLAIM-OWNED COMPLETION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_complete_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_response_status INTEGER,
    p_response_body JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_response_status IS NULL OR p_response_status NOT BETWEEN 200 AND 299
       OR p_response_body IS NULL
       OR pg_catalog.pg_column_size(p_response_body) > 65536 THEN
        RAISE EXCEPTION 'Invalid idempotency completion input.';
    END IF;

    UPDATE private.idempotency_records
    SET status = 'completed',
        response_status = p_response_status,
        response_body = p_response_body,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 6. CLAIM-OWNED FAILURE
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_fail_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE private.idempotency_records
    SET status = 'failed',
        response_status = NULL,
        response_body = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 7. RESTRICT TABLES AND RPC EXECUTION
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    TO service_role;

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC;

COMMENT ON TABLE private.rate_limit_buckets IS
'Private persistent fixed-window rate-limit buckets. Access only through restricted service-role RPC.';
COMMENT ON TABLE private.idempotency_records IS
'Private persistent idempotency records. Completed operations are retained and never silently reclaimed; stale processing leases can be safely reclaimed with a new claim token.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 029
-- ============================================================
),
    window_started_at TIMESTAMPTZ NOT NULL,
    request_count BIGINT NOT NULL
        CHECK (request_count > 0),
    expires_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX IF NOT EXISTS rate_limit_buckets_expiry_idx
    ON private.rate_limit_buckets (expires_at);

REVOKE ALL ON TABLE private.rate_limit_buckets
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 2. PRIVATE IDEMPOTENCY RECORDS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS private.idempotency_records (
    key_hash CHAR(64) PRIMARY KEY
        CHECK (key_hash ~ '^[0-9a-f]{64}$'),

    operation TEXT NOT NULL
        CHECK (length(operation) BETWEEN 1 AND 120),

    user_id TEXT NOT NULL
        CHECK (length(user_id) BETWEEN 1 AND 200),

    request_hash CHAR(64) NOT NULL
        CHECK (request_hash ~ '^[0-9a-f]{64}$'),

    status TEXT NOT NULL
        CHECK (status IN ('processing', 'completed', 'failed')),

    response_status SMALLINT,
    response_body JSONB,

    claim_token UUID NOT NULL,
    lease_expires_at TIMESTAMPTZ NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,

    CONSTRAINT idempotency_response_state_check CHECK (
        (status = 'completed'
            AND response_status BETWEEN 200 AND 299
            AND response_body IS NOT NULL)
        OR
        (status IN ('processing', 'failed')
            AND response_status IS NULL
            AND response_body IS NULL)
    ),

    CONSTRAINT idempotency_response_size_check CHECK (
        response_body IS NULL OR pg_catalog.pg_column_size(response_body) <= 65536
    )
);

CREATE INDEX IF NOT EXISTS idempotency_records_expiry_idx
    ON private.idempotency_records (expires_at);

CREATE INDEX IF NOT EXISTS idempotency_records_processing_lease_idx
    ON private.idempotency_records (lease_expires_at)
    WHERE status = 'processing';

REVOKE ALL ON TABLE private.idempotency_records
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 3. ATOMIC FIXED-WINDOW RATE LIMIT CONSUMPTION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_consume_rate_limit(
    p_bucket_key TEXT,
    p_limit INTEGER,
    p_window_seconds INTEGER
)
RETURNS TABLE (
    allowed BOOLEAN,
    limit_value INTEGER,
    remaining INTEGER,
    reset_at_ms BIGINT,
    retry_after_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_window_start TIMESTAMPTZ;
    v_window_end TIMESTAMPTZ;
    v_count BIGINT;
BEGIN
    IF p_bucket_key IS NULL
       OR length(p_bucket_key) <> 72
       OR p_bucket_key !~ '^[a-z0-9_-]{1,8}:[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'Invalid rate-limit bucket key.';
    END IF;

    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
        RAISE EXCEPTION 'Invalid rate-limit maximum.';
    END IF;

    IF p_window_seconds IS NULL
       OR p_window_seconds < 1
       OR p_window_seconds > 2592000 THEN
        RAISE EXCEPTION 'Invalid rate-limit window.';
    END IF;

    v_window_start := pg_catalog.to_timestamp(
        pg_catalog.floor(
            extract(epoch FROM v_now) / p_window_seconds
        ) * p_window_seconds
    );

    v_window_end := v_window_start
        + pg_catalog.make_interval(secs => p_window_seconds);

    INSERT INTO private.rate_limit_buckets AS current_bucket (
        bucket_key,
        window_started_at,
        request_count,
        expires_at,
        updated_at
    )
    VALUES (
        p_bucket_key,
        v_window_start,
        1,
        v_window_end + pg_catalog.make_interval(secs => p_window_seconds),
        v_now
    )
    ON CONFLICT (bucket_key)
    DO UPDATE SET
        window_started_at = EXCLUDED.window_started_at,
        request_count = CASE
            WHEN current_bucket.window_started_at = EXCLUDED.window_started_at
                THEN current_bucket.request_count + 1
            ELSE 1
        END,
        expires_at = EXCLUDED.expires_at,
        updated_at = EXCLUDED.updated_at
    RETURNING current_bucket.request_count
    INTO v_count;

    RETURN QUERY
    SELECT
        v_count <= p_limit,
        p_limit,
        GREATEST(0, p_limit - LEAST(v_count, p_limit::BIGINT))::INTEGER,
        (extract(epoch FROM v_window_end) * 1000)::BIGINT,
        CASE
            WHEN v_count <= p_limit THEN 0
            ELSE GREATEST(
                1,
                pg_catalog.ceil(
                    extract(epoch FROM (v_window_end - v_now))
                )::INTEGER
            )
        END;
END;
$function$;


-- ------------------------------------------------------------
-- 4. ATOMIC IDEMPOTENCY CLAIM / SAFE STALE-LEASE RECOVERY
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_claim_idempotency(
    p_key_hash TEXT,
    p_operation TEXT,
    p_user_id TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_expires_at_ms BIGINT,
    p_lease_seconds INTEGER DEFAULT 300
)
RETURNS TABLE (
    acquired BOOLEAN,
    record JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_row private.idempotency_records%ROWTYPE;
    v_acquired BOOLEAN := FALSE;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_operation IS NULL OR length(p_operation) NOT BETWEEN 1 AND 120
       OR p_user_id IS NULL OR length(p_user_id) NOT BETWEEN 1 AND 200
       OR p_expires_at_ms IS NULL OR p_expires_at_ms <= 0
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 1800 THEN
        RAISE EXCEPTION 'Invalid idempotency claim input.';
    END IF;

    INSERT INTO private.idempotency_records (
        key_hash,
        operation,
        user_id,
        request_hash,
        status,
        claim_token,
        lease_expires_at,
        expires_at
    )
    VALUES (
        p_key_hash,
        p_operation,
        p_user_id,
        p_request_hash,
        'processing',
        p_claim_token,
        v_now + pg_catalog.make_interval(secs => p_lease_seconds),
        pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
    )
    ON CONFLICT (key_hash) DO NOTHING;

    SELECT *
    INTO v_row
    FROM private.idempotency_records
    WHERE key_hash = p_key_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to load idempotency claim.';
    END IF;

    IF v_row.operation <> p_operation OR v_row.user_id <> p_user_id THEN
        -- Hash collisions or adapter misuse must fail closed.
        RAISE EXCEPTION 'Idempotency key scope mismatch.';
    END IF;

    IF v_row.request_hash = p_request_hash
       AND v_row.status = 'processing'
       AND v_row.lease_expires_at <= v_now THEN

        UPDATE private.idempotency_records
        SET claim_token = p_claim_token,
            lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
            expires_at = GREATEST(
                expires_at,
                pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
            ),
            updated_at = v_now
        WHERE key_hash = p_key_hash
        RETURNING * INTO v_row;

        v_acquired := TRUE;
    ELSIF v_row.claim_token = p_claim_token
          AND v_row.status = 'processing' THEN
        v_acquired := TRUE;
    END IF;

    RETURN QUERY
    SELECT
        v_acquired,
        pg_catalog.jsonb_build_object(
            'keyHash', v_row.key_hash,
            'operation', v_row.operation,
            'userId', v_row.user_id,
            'requestHash', v_row.request_hash,
            'status', v_row.status,
            'responseStatus', v_row.response_status,
            'responseBody', v_row.response_body,
            'claimToken', v_row.claim_token,
            'leaseExpiresAt', (extract(epoch FROM v_row.lease_expires_at) * 1000)::BIGINT,
            'createdAt', (extract(epoch FROM v_row.created_at) * 1000)::BIGINT,
            'updatedAt', (extract(epoch FROM v_row.updated_at) * 1000)::BIGINT,
            'expiresAt', (extract(epoch FROM v_row.expires_at) * 1000)::BIGINT
        );
END;
$function$;


-- ------------------------------------------------------------
-- 5. CLAIM-OWNED COMPLETION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_complete_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_response_status INTEGER,
    p_response_body JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_response_status IS NULL OR p_response_status NOT BETWEEN 200 AND 299
       OR p_response_body IS NULL
       OR pg_catalog.pg_column_size(p_response_body) > 65536 THEN
        RAISE EXCEPTION 'Invalid idempotency completion input.';
    END IF;

    UPDATE private.idempotency_records
    SET status = 'completed',
        response_status = p_response_status,
        response_body = p_response_body,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 6. CLAIM-OWNED FAILURE
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_fail_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE private.idempotency_records
    SET status = 'failed',
        response_status = NULL,
        response_body = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 7. RESTRICT TABLES AND RPC EXECUTION
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    TO service_role;

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC;

COMMENT ON TABLE private.rate_limit_buckets IS
'Private persistent fixed-window rate-limit buckets. Access only through restricted service-role RPC.';
COMMENT ON TABLE private.idempotency_records IS
'Private persistent idempotency records. Completed operations are retained and never silently reclaimed; stale processing leases can be safely reclaimed with a new claim token.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 029
-- ============================================================
 THEN
        RAISE EXCEPTION 'Invalid rate-limit bucket key.';
    END IF;

    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
        RAISE EXCEPTION 'Invalid rate-limit maximum.';
    END IF;

    IF p_window_seconds IS NULL
       OR p_window_seconds < 1
       OR p_window_seconds > 2592000 THEN
        RAISE EXCEPTION 'Invalid rate-limit window.';
    END IF;

    v_window_start := pg_catalog.to_timestamp(
        pg_catalog.floor(
            extract(epoch FROM v_now) / p_window_seconds
        ) * p_window_seconds
    );

    v_window_end := v_window_start
        + pg_catalog.make_interval(secs => p_window_seconds);

    INSERT INTO private.rate_limit_buckets AS current_bucket (
        bucket_key,
        window_started_at,
        request_count,
        expires_at,
        updated_at
    )
    VALUES (
        p_bucket_key,
        v_window_start,
        1,
        v_window_end + pg_catalog.make_interval(secs => p_window_seconds),
        v_now
    )
    ON CONFLICT (bucket_key)
    DO UPDATE SET
        window_started_at = EXCLUDED.window_started_at,
        request_count = CASE
            WHEN current_bucket.window_started_at = EXCLUDED.window_started_at
                THEN current_bucket.request_count + 1
            ELSE 1
        END,
        expires_at = EXCLUDED.expires_at,
        updated_at = EXCLUDED.updated_at
    RETURNING current_bucket.request_count
    INTO v_count;

    RETURN QUERY
    SELECT
        v_count <= p_limit,
        p_limit,
        GREATEST(0, p_limit - LEAST(v_count, p_limit::BIGINT))::INTEGER,
        (extract(epoch FROM v_window_end) * 1000)::BIGINT,
        CASE
            WHEN v_count <= p_limit THEN 0
            ELSE GREATEST(
                1,
                pg_catalog.ceil(
                    extract(epoch FROM (v_window_end - v_now))
                )::INTEGER
            )
        END;
END;
$function$;


-- ------------------------------------------------------------
-- 4. ATOMIC IDEMPOTENCY CLAIM / SAFE STALE-LEASE RECOVERY
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_claim_idempotency(
    p_key_hash TEXT,
    p_operation TEXT,
    p_user_id TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_expires_at_ms BIGINT,
    p_lease_seconds INTEGER DEFAULT 300
)
RETURNS TABLE (
    acquired BOOLEAN,
    record JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_row private.idempotency_records%ROWTYPE;
    v_acquired BOOLEAN := FALSE;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_operation IS NULL OR length(p_operation) NOT BETWEEN 1 AND 120
       OR p_user_id IS NULL OR length(p_user_id) NOT BETWEEN 1 AND 200
       OR p_expires_at_ms IS NULL OR p_expires_at_ms <= 0
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 1800 THEN
        RAISE EXCEPTION 'Invalid idempotency claim input.';
    END IF;

    INSERT INTO private.idempotency_records (
        key_hash,
        operation,
        user_id,
        request_hash,
        status,
        claim_token,
        lease_expires_at,
        expires_at
    )
    VALUES (
        p_key_hash,
        p_operation,
        p_user_id,
        p_request_hash,
        'processing',
        p_claim_token,
        v_now + pg_catalog.make_interval(secs => p_lease_seconds),
        pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
    )
    ON CONFLICT (key_hash) DO NOTHING;

    SELECT *
    INTO v_row
    FROM private.idempotency_records
    WHERE key_hash = p_key_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to load idempotency claim.';
    END IF;

    IF v_row.operation <> p_operation OR v_row.user_id <> p_user_id THEN
        -- Hash collisions or adapter misuse must fail closed.
        RAISE EXCEPTION 'Idempotency key scope mismatch.';
    END IF;

    IF v_row.request_hash = p_request_hash
       AND v_row.status = 'processing'
       AND v_row.lease_expires_at <= v_now THEN

        UPDATE private.idempotency_records
        SET claim_token = p_claim_token,
            lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
            expires_at = GREATEST(
                expires_at,
                pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
            ),
            updated_at = v_now
        WHERE key_hash = p_key_hash
        RETURNING * INTO v_row;

        v_acquired := TRUE;
    ELSIF v_row.claim_token = p_claim_token
          AND v_row.status = 'processing' THEN
        v_acquired := TRUE;
    END IF;

    RETURN QUERY
    SELECT
        v_acquired,
        pg_catalog.jsonb_build_object(
            'keyHash', v_row.key_hash,
            'operation', v_row.operation,
            'userId', v_row.user_id,
            'requestHash', v_row.request_hash,
            'status', v_row.status,
            'responseStatus', v_row.response_status,
            'responseBody', v_row.response_body,
            'claimToken', v_row.claim_token,
            'leaseExpiresAt', (extract(epoch FROM v_row.lease_expires_at) * 1000)::BIGINT,
            'createdAt', (extract(epoch FROM v_row.created_at) * 1000)::BIGINT,
            'updatedAt', (extract(epoch FROM v_row.updated_at) * 1000)::BIGINT,
            'expiresAt', (extract(epoch FROM v_row.expires_at) * 1000)::BIGINT
        );
END;
$function$;


-- ------------------------------------------------------------
-- 5. CLAIM-OWNED COMPLETION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_complete_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_response_status INTEGER,
    p_response_body JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_response_status IS NULL OR p_response_status NOT BETWEEN 200 AND 299
       OR p_response_body IS NULL
       OR pg_catalog.pg_column_size(p_response_body) > 65536 THEN
        RAISE EXCEPTION 'Invalid idempotency completion input.';
    END IF;

    UPDATE private.idempotency_records
    SET status = 'completed',
        response_status = p_response_status,
        response_body = p_response_body,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 6. CLAIM-OWNED FAILURE
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_fail_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE private.idempotency_records
    SET status = 'failed',
        response_status = NULL,
        response_body = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 7. RESTRICT TABLES AND RPC EXECUTION
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    TO service_role;

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC;

COMMENT ON TABLE private.rate_limit_buckets IS
'Private persistent fixed-window rate-limit buckets. Access only through restricted service-role RPC.';
COMMENT ON TABLE private.idempotency_records IS
'Private persistent idempotency records. Completed operations are retained and never silently reclaimed; stale processing leases can be safely reclaimed with a new claim token.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 029
-- ============================================================
),
    window_started_at TIMESTAMPTZ NOT NULL,
    request_count BIGINT NOT NULL
        CHECK (request_count > 0),
    expires_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX IF NOT EXISTS rate_limit_buckets_expiry_idx
    ON private.rate_limit_buckets (expires_at);

REVOKE ALL ON TABLE private.rate_limit_buckets
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 2. PRIVATE IDEMPOTENCY RECORDS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS private.idempotency_records (
    key_hash CHAR(64) PRIMARY KEY
        CHECK (key_hash ~ '^[0-9a-f]{64}$'),

    operation TEXT NOT NULL
        CHECK (length(operation) BETWEEN 1 AND 120),

    user_id TEXT NOT NULL
        CHECK (length(user_id) BETWEEN 1 AND 200),

    request_hash CHAR(64) NOT NULL
        CHECK (request_hash ~ '^[0-9a-f]{64}$'),

    status TEXT NOT NULL
        CHECK (status IN ('processing', 'completed', 'failed')),

    response_status SMALLINT,
    response_body JSONB,

    claim_token UUID NOT NULL,
    lease_expires_at TIMESTAMPTZ NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,

    CONSTRAINT idempotency_response_state_check CHECK (
        (status = 'completed'
            AND response_status BETWEEN 200 AND 299
            AND response_body IS NOT NULL)
        OR
        (status IN ('processing', 'failed')
            AND response_status IS NULL
            AND response_body IS NULL)
    ),

    CONSTRAINT idempotency_response_size_check CHECK (
        response_body IS NULL OR pg_catalog.pg_column_size(response_body) <= 65536
    )
);

CREATE INDEX IF NOT EXISTS idempotency_records_expiry_idx
    ON private.idempotency_records (expires_at);

CREATE INDEX IF NOT EXISTS idempotency_records_processing_lease_idx
    ON private.idempotency_records (lease_expires_at)
    WHERE status = 'processing';

REVOKE ALL ON TABLE private.idempotency_records
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 3. ATOMIC FIXED-WINDOW RATE LIMIT CONSUMPTION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_consume_rate_limit(
    p_bucket_key TEXT,
    p_limit INTEGER,
    p_window_seconds INTEGER
)
RETURNS TABLE (
    allowed BOOLEAN,
    limit_value INTEGER,
    remaining INTEGER,
    reset_at_ms BIGINT,
    retry_after_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_window_start TIMESTAMPTZ;
    v_window_end TIMESTAMPTZ;
    v_count BIGINT;
BEGIN
    IF p_bucket_key IS NULL
       OR length(p_bucket_key) <> 72
       OR p_bucket_key !~ '^[a-z0-9_-]{1,8}:[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'Invalid rate-limit bucket key.';
    END IF;

    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
        RAISE EXCEPTION 'Invalid rate-limit maximum.';
    END IF;

    IF p_window_seconds IS NULL
       OR p_window_seconds < 1
       OR p_window_seconds > 2592000 THEN
        RAISE EXCEPTION 'Invalid rate-limit window.';
    END IF;

    v_window_start := pg_catalog.to_timestamp(
        pg_catalog.floor(
            extract(epoch FROM v_now) / p_window_seconds
        ) * p_window_seconds
    );

    v_window_end := v_window_start
        + pg_catalog.make_interval(secs => p_window_seconds);

    INSERT INTO private.rate_limit_buckets AS current_bucket (
        bucket_key,
        window_started_at,
        request_count,
        expires_at,
        updated_at
    )
    VALUES (
        p_bucket_key,
        v_window_start,
        1,
        v_window_end + pg_catalog.make_interval(secs => p_window_seconds),
        v_now
    )
    ON CONFLICT (bucket_key)
    DO UPDATE SET
        window_started_at = EXCLUDED.window_started_at,
        request_count = CASE
            WHEN current_bucket.window_started_at = EXCLUDED.window_started_at
                THEN current_bucket.request_count + 1
            ELSE 1
        END,
        expires_at = EXCLUDED.expires_at,
        updated_at = EXCLUDED.updated_at
    RETURNING current_bucket.request_count
    INTO v_count;

    RETURN QUERY
    SELECT
        v_count <= p_limit,
        p_limit,
        GREATEST(0, p_limit - LEAST(v_count, p_limit::BIGINT))::INTEGER,
        (extract(epoch FROM v_window_end) * 1000)::BIGINT,
        CASE
            WHEN v_count <= p_limit THEN 0
            ELSE GREATEST(
                1,
                pg_catalog.ceil(
                    extract(epoch FROM (v_window_end - v_now))
                )::INTEGER
            )
        END;
END;
$function$;


-- ------------------------------------------------------------
-- 4. ATOMIC IDEMPOTENCY CLAIM / SAFE STALE-LEASE RECOVERY
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_claim_idempotency(
    p_key_hash TEXT,
    p_operation TEXT,
    p_user_id TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_expires_at_ms BIGINT,
    p_lease_seconds INTEGER DEFAULT 300
)
RETURNS TABLE (
    acquired BOOLEAN,
    record JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_row private.idempotency_records%ROWTYPE;
    v_acquired BOOLEAN := FALSE;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_operation IS NULL OR length(p_operation) NOT BETWEEN 1 AND 120
       OR p_user_id IS NULL OR length(p_user_id) NOT BETWEEN 1 AND 200
       OR p_expires_at_ms IS NULL OR p_expires_at_ms <= 0
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 1800 THEN
        RAISE EXCEPTION 'Invalid idempotency claim input.';
    END IF;

    INSERT INTO private.idempotency_records (
        key_hash,
        operation,
        user_id,
        request_hash,
        status,
        claim_token,
        lease_expires_at,
        expires_at
    )
    VALUES (
        p_key_hash,
        p_operation,
        p_user_id,
        p_request_hash,
        'processing',
        p_claim_token,
        v_now + pg_catalog.make_interval(secs => p_lease_seconds),
        pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
    )
    ON CONFLICT (key_hash) DO NOTHING;

    SELECT *
    INTO v_row
    FROM private.idempotency_records
    WHERE key_hash = p_key_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to load idempotency claim.';
    END IF;

    IF v_row.operation <> p_operation OR v_row.user_id <> p_user_id THEN
        -- Hash collisions or adapter misuse must fail closed.
        RAISE EXCEPTION 'Idempotency key scope mismatch.';
    END IF;

    IF v_row.request_hash = p_request_hash
       AND v_row.status = 'processing'
       AND v_row.lease_expires_at <= v_now THEN

        UPDATE private.idempotency_records
        SET claim_token = p_claim_token,
            lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
            expires_at = GREATEST(
                expires_at,
                pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
            ),
            updated_at = v_now
        WHERE key_hash = p_key_hash
        RETURNING * INTO v_row;

        v_acquired := TRUE;
    ELSIF v_row.claim_token = p_claim_token
          AND v_row.status = 'processing' THEN
        v_acquired := TRUE;
    END IF;

    RETURN QUERY
    SELECT
        v_acquired,
        pg_catalog.jsonb_build_object(
            'keyHash', v_row.key_hash,
            'operation', v_row.operation,
            'userId', v_row.user_id,
            'requestHash', v_row.request_hash,
            'status', v_row.status,
            'responseStatus', v_row.response_status,
            'responseBody', v_row.response_body,
            'claimToken', v_row.claim_token,
            'leaseExpiresAt', (extract(epoch FROM v_row.lease_expires_at) * 1000)::BIGINT,
            'createdAt', (extract(epoch FROM v_row.created_at) * 1000)::BIGINT,
            'updatedAt', (extract(epoch FROM v_row.updated_at) * 1000)::BIGINT,
            'expiresAt', (extract(epoch FROM v_row.expires_at) * 1000)::BIGINT
        );
END;
$function$;


-- ------------------------------------------------------------
-- 5. CLAIM-OWNED COMPLETION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_complete_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_response_status INTEGER,
    p_response_body JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_response_status IS NULL OR p_response_status NOT BETWEEN 200 AND 299
       OR p_response_body IS NULL
       OR pg_catalog.pg_column_size(p_response_body) > 65536 THEN
        RAISE EXCEPTION 'Invalid idempotency completion input.';
    END IF;

    UPDATE private.idempotency_records
    SET status = 'completed',
        response_status = p_response_status,
        response_body = p_response_body,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 6. CLAIM-OWNED FAILURE
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_fail_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE private.idempotency_records
    SET status = 'failed',
        response_status = NULL,
        response_body = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 7. RESTRICT TABLES AND RPC EXECUTION
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    TO service_role;

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC;

COMMENT ON TABLE private.rate_limit_buckets IS
'Private persistent fixed-window rate-limit buckets. Access only through restricted service-role RPC.';
COMMENT ON TABLE private.idempotency_records IS
'Private persistent idempotency records. Completed operations are retained and never silently reclaimed; stale processing leases can be safely reclaimed with a new claim token.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 029
-- ============================================================
 THEN
        RAISE EXCEPTION 'Invalid rate-limit bucket key.';
    END IF;

    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
        RAISE EXCEPTION 'Invalid rate-limit maximum.';
    END IF;

    IF p_window_seconds IS NULL
       OR p_window_seconds < 1
       OR p_window_seconds > 2592000 THEN
        RAISE EXCEPTION 'Invalid rate-limit window.';
    END IF;

    v_window_start := pg_catalog.to_timestamp(
        pg_catalog.floor(
            extract(epoch FROM v_now) / p_window_seconds
        ) * p_window_seconds
    );

    v_window_end := v_window_start
        + pg_catalog.make_interval(secs => p_window_seconds);

    INSERT INTO private.rate_limit_buckets AS current_bucket (
        bucket_key,
        window_started_at,
        request_count,
        expires_at,
        updated_at
    )
    VALUES (
        p_bucket_key,
        v_window_start,
        1,
        v_window_end + pg_catalog.make_interval(secs => p_window_seconds),
        v_now
    )
    ON CONFLICT (bucket_key)
    DO UPDATE SET
        window_started_at = EXCLUDED.window_started_at,
        request_count = CASE
            WHEN current_bucket.window_started_at = EXCLUDED.window_started_at
                THEN current_bucket.request_count + 1
            ELSE 1
        END,
        expires_at = EXCLUDED.expires_at,
        updated_at = EXCLUDED.updated_at
    RETURNING current_bucket.request_count
    INTO v_count;

    RETURN QUERY
    SELECT
        v_count <= p_limit,
        p_limit,
        GREATEST(0, p_limit - LEAST(v_count, p_limit::BIGINT))::INTEGER,
        (extract(epoch FROM v_window_end) * 1000)::BIGINT,
        CASE
            WHEN v_count <= p_limit THEN 0
            ELSE GREATEST(
                1,
                pg_catalog.ceil(
                    extract(epoch FROM (v_window_end - v_now))
                )::INTEGER
            )
        END;
END;
$function$;


-- ------------------------------------------------------------
-- 4. ATOMIC IDEMPOTENCY CLAIM / SAFE STALE-LEASE RECOVERY
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_claim_idempotency(
    p_key_hash TEXT,
    p_operation TEXT,
    p_user_id TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_expires_at_ms BIGINT,
    p_lease_seconds INTEGER DEFAULT 300
)
RETURNS TABLE (
    acquired BOOLEAN,
    record JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_row private.idempotency_records%ROWTYPE;
    v_acquired BOOLEAN := FALSE;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_operation IS NULL OR length(p_operation) NOT BETWEEN 1 AND 120
       OR p_user_id IS NULL OR length(p_user_id) NOT BETWEEN 1 AND 200
       OR p_expires_at_ms IS NULL OR p_expires_at_ms <= 0
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 1800 THEN
        RAISE EXCEPTION 'Invalid idempotency claim input.';
    END IF;

    INSERT INTO private.idempotency_records (
        key_hash,
        operation,
        user_id,
        request_hash,
        status,
        claim_token,
        lease_expires_at,
        expires_at
    )
    VALUES (
        p_key_hash,
        p_operation,
        p_user_id,
        p_request_hash,
        'processing',
        p_claim_token,
        v_now + pg_catalog.make_interval(secs => p_lease_seconds),
        pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
    )
    ON CONFLICT (key_hash) DO NOTHING;

    SELECT *
    INTO v_row
    FROM private.idempotency_records
    WHERE key_hash = p_key_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to load idempotency claim.';
    END IF;

    IF v_row.operation <> p_operation OR v_row.user_id <> p_user_id THEN
        -- Hash collisions or adapter misuse must fail closed.
        RAISE EXCEPTION 'Idempotency key scope mismatch.';
    END IF;

    IF v_row.request_hash = p_request_hash
       AND v_row.status = 'processing'
       AND v_row.lease_expires_at <= v_now THEN

        UPDATE private.idempotency_records
        SET claim_token = p_claim_token,
            lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
            expires_at = GREATEST(
                expires_at,
                pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
            ),
            updated_at = v_now
        WHERE key_hash = p_key_hash
        RETURNING * INTO v_row;

        v_acquired := TRUE;
    ELSIF v_row.claim_token = p_claim_token
          AND v_row.status = 'processing' THEN
        v_acquired := TRUE;
    END IF;

    RETURN QUERY
    SELECT
        v_acquired,
        pg_catalog.jsonb_build_object(
            'keyHash', v_row.key_hash,
            'operation', v_row.operation,
            'userId', v_row.user_id,
            'requestHash', v_row.request_hash,
            'status', v_row.status,
            'responseStatus', v_row.response_status,
            'responseBody', v_row.response_body,
            'claimToken', v_row.claim_token,
            'leaseExpiresAt', (extract(epoch FROM v_row.lease_expires_at) * 1000)::BIGINT,
            'createdAt', (extract(epoch FROM v_row.created_at) * 1000)::BIGINT,
            'updatedAt', (extract(epoch FROM v_row.updated_at) * 1000)::BIGINT,
            'expiresAt', (extract(epoch FROM v_row.expires_at) * 1000)::BIGINT
        );
END;
$function$;


-- ------------------------------------------------------------
-- 5. CLAIM-OWNED COMPLETION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_complete_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_response_status INTEGER,
    p_response_body JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_response_status IS NULL OR p_response_status NOT BETWEEN 200 AND 299
       OR p_response_body IS NULL
       OR pg_catalog.pg_column_size(p_response_body) > 65536 THEN
        RAISE EXCEPTION 'Invalid idempotency completion input.';
    END IF;

    UPDATE private.idempotency_records
    SET status = 'completed',
        response_status = p_response_status,
        response_body = p_response_body,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 6. CLAIM-OWNED FAILURE
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_fail_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE private.idempotency_records
    SET status = 'failed',
        response_status = NULL,
        response_body = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 7. RESTRICT TABLES AND RPC EXECUTION
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    TO service_role;

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC;

COMMENT ON TABLE private.rate_limit_buckets IS
'Private persistent fixed-window rate-limit buckets. Access only through restricted service-role RPC.';
COMMENT ON TABLE private.idempotency_records IS
'Private persistent idempotency records. Completed operations are retained and never silently reclaimed; stale processing leases can be safely reclaimed with a new claim token.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 029
-- ============================================================
),
    window_started_at TIMESTAMPTZ NOT NULL,
    request_count BIGINT NOT NULL
        CHECK (request_count > 0),
    expires_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX IF NOT EXISTS rate_limit_buckets_expiry_idx
    ON private.rate_limit_buckets (expires_at);

REVOKE ALL ON TABLE private.rate_limit_buckets
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 2. PRIVATE IDEMPOTENCY RECORDS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS private.idempotency_records (
    key_hash CHAR(64) PRIMARY KEY
        CHECK (key_hash ~ '^[0-9a-f]{64}$'),

    operation TEXT NOT NULL
        CHECK (length(operation) BETWEEN 1 AND 120),

    user_id TEXT NOT NULL
        CHECK (length(user_id) BETWEEN 1 AND 200),

    request_hash CHAR(64) NOT NULL
        CHECK (request_hash ~ '^[0-9a-f]{64}$'),

    status TEXT NOT NULL
        CHECK (status IN ('processing', 'completed', 'failed')),

    response_status SMALLINT,
    response_body JSONB,

    claim_token UUID NOT NULL,
    lease_expires_at TIMESTAMPTZ NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,

    CONSTRAINT idempotency_response_state_check CHECK (
        (status = 'completed'
            AND response_status BETWEEN 200 AND 299
            AND response_body IS NOT NULL)
        OR
        (status IN ('processing', 'failed')
            AND response_status IS NULL
            AND response_body IS NULL)
    ),

    CONSTRAINT idempotency_response_size_check CHECK (
        response_body IS NULL OR pg_catalog.pg_column_size(response_body) <= 65536
    )
);

CREATE INDEX IF NOT EXISTS idempotency_records_expiry_idx
    ON private.idempotency_records (expires_at);

CREATE INDEX IF NOT EXISTS idempotency_records_processing_lease_idx
    ON private.idempotency_records (lease_expires_at)
    WHERE status = 'processing';

REVOKE ALL ON TABLE private.idempotency_records
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 3. ATOMIC FIXED-WINDOW RATE LIMIT CONSUMPTION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_consume_rate_limit(
    p_bucket_key TEXT,
    p_limit INTEGER,
    p_window_seconds INTEGER
)
RETURNS TABLE (
    allowed BOOLEAN,
    limit_value INTEGER,
    remaining INTEGER,
    reset_at_ms BIGINT,
    retry_after_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_window_start TIMESTAMPTZ;
    v_window_end TIMESTAMPTZ;
    v_count BIGINT;
BEGIN
    IF p_bucket_key IS NULL
       OR length(p_bucket_key) <> 72
       OR p_bucket_key !~ '^[a-z0-9_-]{1,8}:[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'Invalid rate-limit bucket key.';
    END IF;

    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
        RAISE EXCEPTION 'Invalid rate-limit maximum.';
    END IF;

    IF p_window_seconds IS NULL
       OR p_window_seconds < 1
       OR p_window_seconds > 2592000 THEN
        RAISE EXCEPTION 'Invalid rate-limit window.';
    END IF;

    v_window_start := pg_catalog.to_timestamp(
        pg_catalog.floor(
            extract(epoch FROM v_now) / p_window_seconds
        ) * p_window_seconds
    );

    v_window_end := v_window_start
        + pg_catalog.make_interval(secs => p_window_seconds);

    INSERT INTO private.rate_limit_buckets AS current_bucket (
        bucket_key,
        window_started_at,
        request_count,
        expires_at,
        updated_at
    )
    VALUES (
        p_bucket_key,
        v_window_start,
        1,
        v_window_end + pg_catalog.make_interval(secs => p_window_seconds),
        v_now
    )
    ON CONFLICT (bucket_key)
    DO UPDATE SET
        window_started_at = EXCLUDED.window_started_at,
        request_count = CASE
            WHEN current_bucket.window_started_at = EXCLUDED.window_started_at
                THEN current_bucket.request_count + 1
            ELSE 1
        END,
        expires_at = EXCLUDED.expires_at,
        updated_at = EXCLUDED.updated_at
    RETURNING current_bucket.request_count
    INTO v_count;

    RETURN QUERY
    SELECT
        v_count <= p_limit,
        p_limit,
        GREATEST(0, p_limit - LEAST(v_count, p_limit::BIGINT))::INTEGER,
        (extract(epoch FROM v_window_end) * 1000)::BIGINT,
        CASE
            WHEN v_count <= p_limit THEN 0
            ELSE GREATEST(
                1,
                pg_catalog.ceil(
                    extract(epoch FROM (v_window_end - v_now))
                )::INTEGER
            )
        END;
END;
$function$;


-- ------------------------------------------------------------
-- 4. ATOMIC IDEMPOTENCY CLAIM / SAFE STALE-LEASE RECOVERY
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_claim_idempotency(
    p_key_hash TEXT,
    p_operation TEXT,
    p_user_id TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_expires_at_ms BIGINT,
    p_lease_seconds INTEGER DEFAULT 300
)
RETURNS TABLE (
    acquired BOOLEAN,
    record JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_row private.idempotency_records%ROWTYPE;
    v_acquired BOOLEAN := FALSE;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_operation IS NULL OR length(p_operation) NOT BETWEEN 1 AND 120
       OR p_user_id IS NULL OR length(p_user_id) NOT BETWEEN 1 AND 200
       OR p_expires_at_ms IS NULL OR p_expires_at_ms <= 0
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 1800 THEN
        RAISE EXCEPTION 'Invalid idempotency claim input.';
    END IF;

    INSERT INTO private.idempotency_records (
        key_hash,
        operation,
        user_id,
        request_hash,
        status,
        claim_token,
        lease_expires_at,
        expires_at
    )
    VALUES (
        p_key_hash,
        p_operation,
        p_user_id,
        p_request_hash,
        'processing',
        p_claim_token,
        v_now + pg_catalog.make_interval(secs => p_lease_seconds),
        pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
    )
    ON CONFLICT (key_hash) DO NOTHING;

    SELECT *
    INTO v_row
    FROM private.idempotency_records
    WHERE key_hash = p_key_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to load idempotency claim.';
    END IF;

    IF v_row.operation <> p_operation OR v_row.user_id <> p_user_id THEN
        -- Hash collisions or adapter misuse must fail closed.
        RAISE EXCEPTION 'Idempotency key scope mismatch.';
    END IF;

    IF v_row.request_hash = p_request_hash
       AND v_row.status = 'processing'
       AND v_row.lease_expires_at <= v_now THEN

        UPDATE private.idempotency_records
        SET claim_token = p_claim_token,
            lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
            expires_at = GREATEST(
                expires_at,
                pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
            ),
            updated_at = v_now
        WHERE key_hash = p_key_hash
        RETURNING * INTO v_row;

        v_acquired := TRUE;
    ELSIF v_row.claim_token = p_claim_token
          AND v_row.status = 'processing' THEN
        v_acquired := TRUE;
    END IF;

    RETURN QUERY
    SELECT
        v_acquired,
        pg_catalog.jsonb_build_object(
            'keyHash', v_row.key_hash,
            'operation', v_row.operation,
            'userId', v_row.user_id,
            'requestHash', v_row.request_hash,
            'status', v_row.status,
            'responseStatus', v_row.response_status,
            'responseBody', v_row.response_body,
            'claimToken', v_row.claim_token,
            'leaseExpiresAt', (extract(epoch FROM v_row.lease_expires_at) * 1000)::BIGINT,
            'createdAt', (extract(epoch FROM v_row.created_at) * 1000)::BIGINT,
            'updatedAt', (extract(epoch FROM v_row.updated_at) * 1000)::BIGINT,
            'expiresAt', (extract(epoch FROM v_row.expires_at) * 1000)::BIGINT
        );
END;
$function$;


-- ------------------------------------------------------------
-- 5. CLAIM-OWNED COMPLETION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_complete_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_response_status INTEGER,
    p_response_body JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_response_status IS NULL OR p_response_status NOT BETWEEN 200 AND 299
       OR p_response_body IS NULL
       OR pg_catalog.pg_column_size(p_response_body) > 65536 THEN
        RAISE EXCEPTION 'Invalid idempotency completion input.';
    END IF;

    UPDATE private.idempotency_records
    SET status = 'completed',
        response_status = p_response_status,
        response_body = p_response_body,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 6. CLAIM-OWNED FAILURE
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_fail_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE private.idempotency_records
    SET status = 'failed',
        response_status = NULL,
        response_body = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 7. RESTRICT TABLES AND RPC EXECUTION
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    TO service_role;

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC;

COMMENT ON TABLE private.rate_limit_buckets IS
'Private persistent fixed-window rate-limit buckets. Access only through restricted service-role RPC.';
COMMENT ON TABLE private.idempotency_records IS
'Private persistent idempotency records. Completed operations are retained and never silently reclaimed; stale processing leases can be safely reclaimed with a new claim token.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 029
-- ============================================================
),
    window_started_at TIMESTAMPTZ NOT NULL,
    request_count BIGINT NOT NULL
        CHECK (request_count > 0),
    expires_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX IF NOT EXISTS rate_limit_buckets_expiry_idx
    ON private.rate_limit_buckets (expires_at);

REVOKE ALL ON TABLE private.rate_limit_buckets
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 2. PRIVATE IDEMPOTENCY RECORDS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS private.idempotency_records (
    key_hash CHAR(64) PRIMARY KEY
        CHECK (key_hash ~ '^[0-9a-f]{64}$'),

    operation TEXT NOT NULL
        CHECK (length(operation) BETWEEN 1 AND 120),

    user_id TEXT NOT NULL
        CHECK (length(user_id) BETWEEN 1 AND 200),

    request_hash CHAR(64) NOT NULL
        CHECK (request_hash ~ '^[0-9a-f]{64}$'),

    status TEXT NOT NULL
        CHECK (status IN ('processing', 'completed', 'failed')),

    response_status SMALLINT,
    response_body JSONB,

    claim_token UUID NOT NULL,
    lease_expires_at TIMESTAMPTZ NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,

    CONSTRAINT idempotency_response_state_check CHECK (
        (status = 'completed'
            AND response_status BETWEEN 200 AND 299
            AND response_body IS NOT NULL)
        OR
        (status IN ('processing', 'failed')
            AND response_status IS NULL
            AND response_body IS NULL)
    ),

    CONSTRAINT idempotency_response_size_check CHECK (
        response_body IS NULL OR pg_catalog.pg_column_size(response_body) <= 65536
    )
);

CREATE INDEX IF NOT EXISTS idempotency_records_expiry_idx
    ON private.idempotency_records (expires_at);

CREATE INDEX IF NOT EXISTS idempotency_records_processing_lease_idx
    ON private.idempotency_records (lease_expires_at)
    WHERE status = 'processing';

REVOKE ALL ON TABLE private.idempotency_records
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 3. ATOMIC FIXED-WINDOW RATE LIMIT CONSUMPTION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_consume_rate_limit(
    p_bucket_key TEXT,
    p_limit INTEGER,
    p_window_seconds INTEGER
)
RETURNS TABLE (
    allowed BOOLEAN,
    limit_value INTEGER,
    remaining INTEGER,
    reset_at_ms BIGINT,
    retry_after_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_window_start TIMESTAMPTZ;
    v_window_end TIMESTAMPTZ;
    v_count BIGINT;
BEGIN
    IF p_bucket_key IS NULL
       OR p_bucket_key !~ '^[A-Za-z0-9_-]{1,64}:[0-9a-f]{64} THEN
        RAISE EXCEPTION 'Invalid rate-limit bucket key.';
    END IF;

    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
        RAISE EXCEPTION 'Invalid rate-limit maximum.';
    END IF;

    IF p_window_seconds IS NULL
       OR p_window_seconds < 1
       OR p_window_seconds > 2592000 THEN
        RAISE EXCEPTION 'Invalid rate-limit window.';
    END IF;

    v_window_start := pg_catalog.to_timestamp(
        pg_catalog.floor(
            extract(epoch FROM v_now) / p_window_seconds
        ) * p_window_seconds
    );

    v_window_end := v_window_start
        + pg_catalog.make_interval(secs => p_window_seconds);

    INSERT INTO private.rate_limit_buckets AS current_bucket (
        bucket_key,
        window_started_at,
        request_count,
        expires_at,
        updated_at
    )
    VALUES (
        p_bucket_key,
        v_window_start,
        1,
        v_window_end + pg_catalog.make_interval(secs => p_window_seconds),
        v_now
    )
    ON CONFLICT (bucket_key)
    DO UPDATE SET
        window_started_at = EXCLUDED.window_started_at,
        request_count = CASE
            WHEN current_bucket.window_started_at = EXCLUDED.window_started_at
                THEN current_bucket.request_count + 1
            ELSE 1
        END,
        expires_at = EXCLUDED.expires_at,
        updated_at = EXCLUDED.updated_at
    RETURNING current_bucket.request_count
    INTO v_count;

    RETURN QUERY
    SELECT
        v_count <= p_limit,
        p_limit,
        GREATEST(0, p_limit - LEAST(v_count, p_limit::BIGINT))::INTEGER,
        (extract(epoch FROM v_window_end) * 1000)::BIGINT,
        CASE
            WHEN v_count <= p_limit THEN 0
            ELSE GREATEST(
                1,
                pg_catalog.ceil(
                    extract(epoch FROM (v_window_end - v_now))
                )::INTEGER
            )
        END;
END;
$function$;


-- ------------------------------------------------------------
-- 4. ATOMIC IDEMPOTENCY CLAIM / SAFE STALE-LEASE RECOVERY
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_claim_idempotency(
    p_key_hash TEXT,
    p_operation TEXT,
    p_user_id TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_expires_at_ms BIGINT,
    p_lease_seconds INTEGER DEFAULT 300
)
RETURNS TABLE (
    acquired BOOLEAN,
    record JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_row private.idempotency_records%ROWTYPE;
    v_acquired BOOLEAN := FALSE;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_operation IS NULL OR length(p_operation) NOT BETWEEN 1 AND 120
       OR p_user_id IS NULL OR length(p_user_id) NOT BETWEEN 1 AND 200
       OR p_expires_at_ms IS NULL OR p_expires_at_ms <= 0
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 1800 THEN
        RAISE EXCEPTION 'Invalid idempotency claim input.';
    END IF;

    INSERT INTO private.idempotency_records (
        key_hash,
        operation,
        user_id,
        request_hash,
        status,
        claim_token,
        lease_expires_at,
        expires_at
    )
    VALUES (
        p_key_hash,
        p_operation,
        p_user_id,
        p_request_hash,
        'processing',
        p_claim_token,
        v_now + pg_catalog.make_interval(secs => p_lease_seconds),
        pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
    )
    ON CONFLICT (key_hash) DO NOTHING;

    SELECT *
    INTO v_row
    FROM private.idempotency_records
    WHERE key_hash = p_key_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to load idempotency claim.';
    END IF;

    IF v_row.operation <> p_operation OR v_row.user_id <> p_user_id THEN
        -- Hash collisions or adapter misuse must fail closed.
        RAISE EXCEPTION 'Idempotency key scope mismatch.';
    END IF;

    IF v_row.request_hash = p_request_hash
       AND v_row.status = 'processing'
       AND v_row.lease_expires_at <= v_now THEN

        UPDATE private.idempotency_records
        SET claim_token = p_claim_token,
            lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
            expires_at = GREATEST(
                expires_at,
                pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
            ),
            updated_at = v_now
        WHERE key_hash = p_key_hash
        RETURNING * INTO v_row;

        v_acquired := TRUE;
    ELSIF v_row.claim_token = p_claim_token
          AND v_row.status = 'processing' THEN
        v_acquired := TRUE;
    END IF;

    RETURN QUERY
    SELECT
        v_acquired,
        pg_catalog.jsonb_build_object(
            'keyHash', v_row.key_hash,
            'operation', v_row.operation,
            'userId', v_row.user_id,
            'requestHash', v_row.request_hash,
            'status', v_row.status,
            'responseStatus', v_row.response_status,
            'responseBody', v_row.response_body,
            'claimToken', v_row.claim_token,
            'leaseExpiresAt', (extract(epoch FROM v_row.lease_expires_at) * 1000)::BIGINT,
            'createdAt', (extract(epoch FROM v_row.created_at) * 1000)::BIGINT,
            'updatedAt', (extract(epoch FROM v_row.updated_at) * 1000)::BIGINT,
            'expiresAt', (extract(epoch FROM v_row.expires_at) * 1000)::BIGINT
        );
END;
$function$;


-- ------------------------------------------------------------
-- 5. CLAIM-OWNED COMPLETION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_complete_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_response_status INTEGER,
    p_response_body JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_response_status IS NULL OR p_response_status NOT BETWEEN 200 AND 299
       OR p_response_body IS NULL
       OR pg_catalog.pg_column_size(p_response_body) > 65536 THEN
        RAISE EXCEPTION 'Invalid idempotency completion input.';
    END IF;

    UPDATE private.idempotency_records
    SET status = 'completed',
        response_status = p_response_status,
        response_body = p_response_body,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 6. CLAIM-OWNED FAILURE
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_fail_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE private.idempotency_records
    SET status = 'failed',
        response_status = NULL,
        response_body = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 7. RESTRICT TABLES AND RPC EXECUTION
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    TO service_role;

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC;

COMMENT ON TABLE private.rate_limit_buckets IS
'Private persistent fixed-window rate-limit buckets. Access only through restricted service-role RPC.';
COMMENT ON TABLE private.idempotency_records IS
'Private persistent idempotency records. Completed operations are retained and never silently reclaimed; stale processing leases can be safely reclaimed with a new claim token.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 029
-- ============================================================
),
    window_started_at TIMESTAMPTZ NOT NULL,
    request_count BIGINT NOT NULL
        CHECK (request_count > 0),
    expires_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX IF NOT EXISTS rate_limit_buckets_expiry_idx
    ON private.rate_limit_buckets (expires_at);

REVOKE ALL ON TABLE private.rate_limit_buckets
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 2. PRIVATE IDEMPOTENCY RECORDS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS private.idempotency_records (
    key_hash CHAR(64) PRIMARY KEY
        CHECK (key_hash ~ '^[0-9a-f]{64}$'),

    operation TEXT NOT NULL
        CHECK (length(operation) BETWEEN 1 AND 120),

    user_id TEXT NOT NULL
        CHECK (length(user_id) BETWEEN 1 AND 200),

    request_hash CHAR(64) NOT NULL
        CHECK (request_hash ~ '^[0-9a-f]{64}$'),

    status TEXT NOT NULL
        CHECK (status IN ('processing', 'completed', 'failed')),

    response_status SMALLINT,
    response_body JSONB,

    claim_token UUID NOT NULL,
    lease_expires_at TIMESTAMPTZ NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,

    CONSTRAINT idempotency_response_state_check CHECK (
        (status = 'completed'
            AND response_status BETWEEN 200 AND 299
            AND response_body IS NOT NULL)
        OR
        (status IN ('processing', 'failed')
            AND response_status IS NULL
            AND response_body IS NULL)
    ),

    CONSTRAINT idempotency_response_size_check CHECK (
        response_body IS NULL OR pg_catalog.pg_column_size(response_body) <= 65536
    )
);

CREATE INDEX IF NOT EXISTS idempotency_records_expiry_idx
    ON private.idempotency_records (expires_at);

CREATE INDEX IF NOT EXISTS idempotency_records_processing_lease_idx
    ON private.idempotency_records (lease_expires_at)
    WHERE status = 'processing';

REVOKE ALL ON TABLE private.idempotency_records
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 3. ATOMIC FIXED-WINDOW RATE LIMIT CONSUMPTION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_consume_rate_limit(
    p_bucket_key TEXT,
    p_limit INTEGER,
    p_window_seconds INTEGER
)
RETURNS TABLE (
    allowed BOOLEAN,
    limit_value INTEGER,
    remaining INTEGER,
    reset_at_ms BIGINT,
    retry_after_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_window_start TIMESTAMPTZ;
    v_window_end TIMESTAMPTZ;
    v_count BIGINT;
BEGIN
    IF p_bucket_key IS NULL
       OR length(p_bucket_key) <> 72
       OR p_bucket_key !~ '^[a-z0-9_-]{1,8}:[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'Invalid rate-limit bucket key.';
    END IF;

    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
        RAISE EXCEPTION 'Invalid rate-limit maximum.';
    END IF;

    IF p_window_seconds IS NULL
       OR p_window_seconds < 1
       OR p_window_seconds > 2592000 THEN
        RAISE EXCEPTION 'Invalid rate-limit window.';
    END IF;

    v_window_start := pg_catalog.to_timestamp(
        pg_catalog.floor(
            extract(epoch FROM v_now) / p_window_seconds
        ) * p_window_seconds
    );

    v_window_end := v_window_start
        + pg_catalog.make_interval(secs => p_window_seconds);

    INSERT INTO private.rate_limit_buckets AS current_bucket (
        bucket_key,
        window_started_at,
        request_count,
        expires_at,
        updated_at
    )
    VALUES (
        p_bucket_key,
        v_window_start,
        1,
        v_window_end + pg_catalog.make_interval(secs => p_window_seconds),
        v_now
    )
    ON CONFLICT (bucket_key)
    DO UPDATE SET
        window_started_at = EXCLUDED.window_started_at,
        request_count = CASE
            WHEN current_bucket.window_started_at = EXCLUDED.window_started_at
                THEN current_bucket.request_count + 1
            ELSE 1
        END,
        expires_at = EXCLUDED.expires_at,
        updated_at = EXCLUDED.updated_at
    RETURNING current_bucket.request_count
    INTO v_count;

    RETURN QUERY
    SELECT
        v_count <= p_limit,
        p_limit,
        GREATEST(0, p_limit - LEAST(v_count, p_limit::BIGINT))::INTEGER,
        (extract(epoch FROM v_window_end) * 1000)::BIGINT,
        CASE
            WHEN v_count <= p_limit THEN 0
            ELSE GREATEST(
                1,
                pg_catalog.ceil(
                    extract(epoch FROM (v_window_end - v_now))
                )::INTEGER
            )
        END;
END;
$function$;


-- ------------------------------------------------------------
-- 4. ATOMIC IDEMPOTENCY CLAIM / SAFE STALE-LEASE RECOVERY
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_claim_idempotency(
    p_key_hash TEXT,
    p_operation TEXT,
    p_user_id TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_expires_at_ms BIGINT,
    p_lease_seconds INTEGER DEFAULT 300
)
RETURNS TABLE (
    acquired BOOLEAN,
    record JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_row private.idempotency_records%ROWTYPE;
    v_acquired BOOLEAN := FALSE;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_operation IS NULL OR length(p_operation) NOT BETWEEN 1 AND 120
       OR p_user_id IS NULL OR length(p_user_id) NOT BETWEEN 1 AND 200
       OR p_expires_at_ms IS NULL OR p_expires_at_ms <= 0
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 1800 THEN
        RAISE EXCEPTION 'Invalid idempotency claim input.';
    END IF;

    INSERT INTO private.idempotency_records (
        key_hash,
        operation,
        user_id,
        request_hash,
        status,
        claim_token,
        lease_expires_at,
        expires_at
    )
    VALUES (
        p_key_hash,
        p_operation,
        p_user_id,
        p_request_hash,
        'processing',
        p_claim_token,
        v_now + pg_catalog.make_interval(secs => p_lease_seconds),
        pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
    )
    ON CONFLICT (key_hash) DO NOTHING;

    SELECT *
    INTO v_row
    FROM private.idempotency_records
    WHERE key_hash = p_key_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to load idempotency claim.';
    END IF;

    IF v_row.operation <> p_operation OR v_row.user_id <> p_user_id THEN
        -- Hash collisions or adapter misuse must fail closed.
        RAISE EXCEPTION 'Idempotency key scope mismatch.';
    END IF;

    IF v_row.request_hash = p_request_hash
       AND v_row.status = 'processing'
       AND v_row.lease_expires_at <= v_now THEN

        UPDATE private.idempotency_records
        SET claim_token = p_claim_token,
            lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
            expires_at = GREATEST(
                expires_at,
                pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
            ),
            updated_at = v_now
        WHERE key_hash = p_key_hash
        RETURNING * INTO v_row;

        v_acquired := TRUE;
    ELSIF v_row.claim_token = p_claim_token
          AND v_row.status = 'processing' THEN
        v_acquired := TRUE;
    END IF;

    RETURN QUERY
    SELECT
        v_acquired,
        pg_catalog.jsonb_build_object(
            'keyHash', v_row.key_hash,
            'operation', v_row.operation,
            'userId', v_row.user_id,
            'requestHash', v_row.request_hash,
            'status', v_row.status,
            'responseStatus', v_row.response_status,
            'responseBody', v_row.response_body,
            'claimToken', v_row.claim_token,
            'leaseExpiresAt', (extract(epoch FROM v_row.lease_expires_at) * 1000)::BIGINT,
            'createdAt', (extract(epoch FROM v_row.created_at) * 1000)::BIGINT,
            'updatedAt', (extract(epoch FROM v_row.updated_at) * 1000)::BIGINT,
            'expiresAt', (extract(epoch FROM v_row.expires_at) * 1000)::BIGINT
        );
END;
$function$;


-- ------------------------------------------------------------
-- 5. CLAIM-OWNED COMPLETION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_complete_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_response_status INTEGER,
    p_response_body JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_response_status IS NULL OR p_response_status NOT BETWEEN 200 AND 299
       OR p_response_body IS NULL
       OR pg_catalog.pg_column_size(p_response_body) > 65536 THEN
        RAISE EXCEPTION 'Invalid idempotency completion input.';
    END IF;

    UPDATE private.idempotency_records
    SET status = 'completed',
        response_status = p_response_status,
        response_body = p_response_body,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 6. CLAIM-OWNED FAILURE
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_fail_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE private.idempotency_records
    SET status = 'failed',
        response_status = NULL,
        response_body = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 7. RESTRICT TABLES AND RPC EXECUTION
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    TO service_role;

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC;

COMMENT ON TABLE private.rate_limit_buckets IS
'Private persistent fixed-window rate-limit buckets. Access only through restricted service-role RPC.';
COMMENT ON TABLE private.idempotency_records IS
'Private persistent idempotency records. Completed operations are retained and never silently reclaimed; stale processing leases can be safely reclaimed with a new claim token.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 029
-- ============================================================
 THEN
        RAISE EXCEPTION 'Invalid rate-limit bucket key.';
    END IF;

    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
        RAISE EXCEPTION 'Invalid rate-limit maximum.';
    END IF;

    IF p_window_seconds IS NULL
       OR p_window_seconds < 1
       OR p_window_seconds > 2592000 THEN
        RAISE EXCEPTION 'Invalid rate-limit window.';
    END IF;

    v_window_start := pg_catalog.to_timestamp(
        pg_catalog.floor(
            extract(epoch FROM v_now) / p_window_seconds
        ) * p_window_seconds
    );

    v_window_end := v_window_start
        + pg_catalog.make_interval(secs => p_window_seconds);

    INSERT INTO private.rate_limit_buckets AS current_bucket (
        bucket_key,
        window_started_at,
        request_count,
        expires_at,
        updated_at
    )
    VALUES (
        p_bucket_key,
        v_window_start,
        1,
        v_window_end + pg_catalog.make_interval(secs => p_window_seconds),
        v_now
    )
    ON CONFLICT (bucket_key)
    DO UPDATE SET
        window_started_at = EXCLUDED.window_started_at,
        request_count = CASE
            WHEN current_bucket.window_started_at = EXCLUDED.window_started_at
                THEN current_bucket.request_count + 1
            ELSE 1
        END,
        expires_at = EXCLUDED.expires_at,
        updated_at = EXCLUDED.updated_at
    RETURNING current_bucket.request_count
    INTO v_count;

    RETURN QUERY
    SELECT
        v_count <= p_limit,
        p_limit,
        GREATEST(0, p_limit - LEAST(v_count, p_limit::BIGINT))::INTEGER,
        (extract(epoch FROM v_window_end) * 1000)::BIGINT,
        CASE
            WHEN v_count <= p_limit THEN 0
            ELSE GREATEST(
                1,
                pg_catalog.ceil(
                    extract(epoch FROM (v_window_end - v_now))
                )::INTEGER
            )
        END;
END;
$function$;


-- ------------------------------------------------------------
-- 4. ATOMIC IDEMPOTENCY CLAIM / SAFE STALE-LEASE RECOVERY
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_claim_idempotency(
    p_key_hash TEXT,
    p_operation TEXT,
    p_user_id TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_expires_at_ms BIGINT,
    p_lease_seconds INTEGER DEFAULT 300
)
RETURNS TABLE (
    acquired BOOLEAN,
    record JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_row private.idempotency_records%ROWTYPE;
    v_acquired BOOLEAN := FALSE;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_operation IS NULL OR length(p_operation) NOT BETWEEN 1 AND 120
       OR p_user_id IS NULL OR length(p_user_id) NOT BETWEEN 1 AND 200
       OR p_expires_at_ms IS NULL OR p_expires_at_ms <= 0
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 1800 THEN
        RAISE EXCEPTION 'Invalid idempotency claim input.';
    END IF;

    INSERT INTO private.idempotency_records (
        key_hash,
        operation,
        user_id,
        request_hash,
        status,
        claim_token,
        lease_expires_at,
        expires_at
    )
    VALUES (
        p_key_hash,
        p_operation,
        p_user_id,
        p_request_hash,
        'processing',
        p_claim_token,
        v_now + pg_catalog.make_interval(secs => p_lease_seconds),
        pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
    )
    ON CONFLICT (key_hash) DO NOTHING;

    SELECT *
    INTO v_row
    FROM private.idempotency_records
    WHERE key_hash = p_key_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to load idempotency claim.';
    END IF;

    IF v_row.operation <> p_operation OR v_row.user_id <> p_user_id THEN
        -- Hash collisions or adapter misuse must fail closed.
        RAISE EXCEPTION 'Idempotency key scope mismatch.';
    END IF;

    IF v_row.request_hash = p_request_hash
       AND v_row.status = 'processing'
       AND v_row.lease_expires_at <= v_now THEN

        UPDATE private.idempotency_records
        SET claim_token = p_claim_token,
            lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
            expires_at = GREATEST(
                expires_at,
                pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
            ),
            updated_at = v_now
        WHERE key_hash = p_key_hash
        RETURNING * INTO v_row;

        v_acquired := TRUE;
    ELSIF v_row.claim_token = p_claim_token
          AND v_row.status = 'processing' THEN
        v_acquired := TRUE;
    END IF;

    RETURN QUERY
    SELECT
        v_acquired,
        pg_catalog.jsonb_build_object(
            'keyHash', v_row.key_hash,
            'operation', v_row.operation,
            'userId', v_row.user_id,
            'requestHash', v_row.request_hash,
            'status', v_row.status,
            'responseStatus', v_row.response_status,
            'responseBody', v_row.response_body,
            'claimToken', v_row.claim_token,
            'leaseExpiresAt', (extract(epoch FROM v_row.lease_expires_at) * 1000)::BIGINT,
            'createdAt', (extract(epoch FROM v_row.created_at) * 1000)::BIGINT,
            'updatedAt', (extract(epoch FROM v_row.updated_at) * 1000)::BIGINT,
            'expiresAt', (extract(epoch FROM v_row.expires_at) * 1000)::BIGINT
        );
END;
$function$;


-- ------------------------------------------------------------
-- 5. CLAIM-OWNED COMPLETION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_complete_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_response_status INTEGER,
    p_response_body JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_response_status IS NULL OR p_response_status NOT BETWEEN 200 AND 299
       OR p_response_body IS NULL
       OR pg_catalog.pg_column_size(p_response_body) > 65536 THEN
        RAISE EXCEPTION 'Invalid idempotency completion input.';
    END IF;

    UPDATE private.idempotency_records
    SET status = 'completed',
        response_status = p_response_status,
        response_body = p_response_body,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 6. CLAIM-OWNED FAILURE
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_fail_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE private.idempotency_records
    SET status = 'failed',
        response_status = NULL,
        response_body = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 7. RESTRICT TABLES AND RPC EXECUTION
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    TO service_role;

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC;

COMMENT ON TABLE private.rate_limit_buckets IS
'Private persistent fixed-window rate-limit buckets. Access only through restricted service-role RPC.';
COMMENT ON TABLE private.idempotency_records IS
'Private persistent idempotency records. Completed operations are retained and never silently reclaimed; stale processing leases can be safely reclaimed with a new claim token.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 029
-- ============================================================
),
    window_started_at TIMESTAMPTZ NOT NULL,
    request_count BIGINT NOT NULL
        CHECK (request_count > 0),
    expires_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX IF NOT EXISTS rate_limit_buckets_expiry_idx
    ON private.rate_limit_buckets (expires_at);

REVOKE ALL ON TABLE private.rate_limit_buckets
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 2. PRIVATE IDEMPOTENCY RECORDS
-- ------------------------------------------------------------

CREATE TABLE IF NOT EXISTS private.idempotency_records (
    key_hash CHAR(64) PRIMARY KEY
        CHECK (key_hash ~ '^[0-9a-f]{64}$'),

    operation TEXT NOT NULL
        CHECK (length(operation) BETWEEN 1 AND 120),

    user_id TEXT NOT NULL
        CHECK (length(user_id) BETWEEN 1 AND 200),

    request_hash CHAR(64) NOT NULL
        CHECK (request_hash ~ '^[0-9a-f]{64}$'),

    status TEXT NOT NULL
        CHECK (status IN ('processing', 'completed', 'failed')),

    response_status SMALLINT,
    response_body JSONB,

    claim_token UUID NOT NULL,
    lease_expires_at TIMESTAMPTZ NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,

    CONSTRAINT idempotency_response_state_check CHECK (
        (status = 'completed'
            AND response_status BETWEEN 200 AND 299
            AND response_body IS NOT NULL)
        OR
        (status IN ('processing', 'failed')
            AND response_status IS NULL
            AND response_body IS NULL)
    ),

    CONSTRAINT idempotency_response_size_check CHECK (
        response_body IS NULL OR pg_catalog.pg_column_size(response_body) <= 65536
    )
);

CREATE INDEX IF NOT EXISTS idempotency_records_expiry_idx
    ON private.idempotency_records (expires_at);

CREATE INDEX IF NOT EXISTS idempotency_records_processing_lease_idx
    ON private.idempotency_records (lease_expires_at)
    WHERE status = 'processing';

REVOKE ALL ON TABLE private.idempotency_records
    FROM PUBLIC, anon, authenticated, service_role;


-- ------------------------------------------------------------
-- 3. ATOMIC FIXED-WINDOW RATE LIMIT CONSUMPTION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_consume_rate_limit(
    p_bucket_key TEXT,
    p_limit INTEGER,
    p_window_seconds INTEGER
)
RETURNS TABLE (
    allowed BOOLEAN,
    limit_value INTEGER,
    remaining INTEGER,
    reset_at_ms BIGINT,
    retry_after_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_window_start TIMESTAMPTZ;
    v_window_end TIMESTAMPTZ;
    v_count BIGINT;
BEGIN
    IF p_bucket_key IS NULL
       OR length(p_bucket_key) <> 72
       OR p_bucket_key !~ '^[a-z0-9_-]{1,8}:[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'Invalid rate-limit bucket key.';
    END IF;

    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
        RAISE EXCEPTION 'Invalid rate-limit maximum.';
    END IF;

    IF p_window_seconds IS NULL
       OR p_window_seconds < 1
       OR p_window_seconds > 2592000 THEN
        RAISE EXCEPTION 'Invalid rate-limit window.';
    END IF;

    v_window_start := pg_catalog.to_timestamp(
        pg_catalog.floor(
            extract(epoch FROM v_now) / p_window_seconds
        ) * p_window_seconds
    );

    v_window_end := v_window_start
        + pg_catalog.make_interval(secs => p_window_seconds);

    INSERT INTO private.rate_limit_buckets AS current_bucket (
        bucket_key,
        window_started_at,
        request_count,
        expires_at,
        updated_at
    )
    VALUES (
        p_bucket_key,
        v_window_start,
        1,
        v_window_end + pg_catalog.make_interval(secs => p_window_seconds),
        v_now
    )
    ON CONFLICT (bucket_key)
    DO UPDATE SET
        window_started_at = EXCLUDED.window_started_at,
        request_count = CASE
            WHEN current_bucket.window_started_at = EXCLUDED.window_started_at
                THEN current_bucket.request_count + 1
            ELSE 1
        END,
        expires_at = EXCLUDED.expires_at,
        updated_at = EXCLUDED.updated_at
    RETURNING current_bucket.request_count
    INTO v_count;

    RETURN QUERY
    SELECT
        v_count <= p_limit,
        p_limit,
        GREATEST(0, p_limit - LEAST(v_count, p_limit::BIGINT))::INTEGER,
        (extract(epoch FROM v_window_end) * 1000)::BIGINT,
        CASE
            WHEN v_count <= p_limit THEN 0
            ELSE GREATEST(
                1,
                pg_catalog.ceil(
                    extract(epoch FROM (v_window_end - v_now))
                )::INTEGER
            )
        END;
END;
$function$;


-- ------------------------------------------------------------
-- 4. ATOMIC IDEMPOTENCY CLAIM / SAFE STALE-LEASE RECOVERY
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_claim_idempotency(
    p_key_hash TEXT,
    p_operation TEXT,
    p_user_id TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_expires_at_ms BIGINT,
    p_lease_seconds INTEGER DEFAULT 300
)
RETURNS TABLE (
    acquired BOOLEAN,
    record JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_row private.idempotency_records%ROWTYPE;
    v_acquired BOOLEAN := FALSE;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_operation IS NULL OR length(p_operation) NOT BETWEEN 1 AND 120
       OR p_user_id IS NULL OR length(p_user_id) NOT BETWEEN 1 AND 200
       OR p_expires_at_ms IS NULL OR p_expires_at_ms <= 0
       OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 1800 THEN
        RAISE EXCEPTION 'Invalid idempotency claim input.';
    END IF;

    INSERT INTO private.idempotency_records (
        key_hash,
        operation,
        user_id,
        request_hash,
        status,
        claim_token,
        lease_expires_at,
        expires_at
    )
    VALUES (
        p_key_hash,
        p_operation,
        p_user_id,
        p_request_hash,
        'processing',
        p_claim_token,
        v_now + pg_catalog.make_interval(secs => p_lease_seconds),
        pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
    )
    ON CONFLICT (key_hash) DO NOTHING;

    SELECT *
    INTO v_row
    FROM private.idempotency_records
    WHERE key_hash = p_key_hash
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unable to load idempotency claim.';
    END IF;

    IF v_row.operation <> p_operation OR v_row.user_id <> p_user_id THEN
        -- Hash collisions or adapter misuse must fail closed.
        RAISE EXCEPTION 'Idempotency key scope mismatch.';
    END IF;

    IF v_row.request_hash = p_request_hash
       AND v_row.status = 'processing'
       AND v_row.lease_expires_at <= v_now THEN

        UPDATE private.idempotency_records
        SET claim_token = p_claim_token,
            lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
            expires_at = GREATEST(
                expires_at,
                pg_catalog.to_timestamp(p_expires_at_ms::DOUBLE PRECISION / 1000.0)
            ),
            updated_at = v_now
        WHERE key_hash = p_key_hash
        RETURNING * INTO v_row;

        v_acquired := TRUE;
    ELSIF v_row.claim_token = p_claim_token
          AND v_row.status = 'processing' THEN
        v_acquired := TRUE;
    END IF;

    RETURN QUERY
    SELECT
        v_acquired,
        pg_catalog.jsonb_build_object(
            'keyHash', v_row.key_hash,
            'operation', v_row.operation,
            'userId', v_row.user_id,
            'requestHash', v_row.request_hash,
            'status', v_row.status,
            'responseStatus', v_row.response_status,
            'responseBody', v_row.response_body,
            'claimToken', v_row.claim_token,
            'leaseExpiresAt', (extract(epoch FROM v_row.lease_expires_at) * 1000)::BIGINT,
            'createdAt', (extract(epoch FROM v_row.created_at) * 1000)::BIGINT,
            'updatedAt', (extract(epoch FROM v_row.updated_at) * 1000)::BIGINT,
            'expiresAt', (extract(epoch FROM v_row.expires_at) * 1000)::BIGINT
        );
END;
$function$;


-- ------------------------------------------------------------
-- 5. CLAIM-OWNED COMPLETION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_complete_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID,
    p_response_status INTEGER,
    p_response_body JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$'
       OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$'
       OR p_claim_token IS NULL
       OR p_response_status IS NULL OR p_response_status NOT BETWEEN 200 AND 299
       OR p_response_body IS NULL
       OR pg_catalog.pg_column_size(p_response_body) > 65536 THEN
        RAISE EXCEPTION 'Invalid idempotency completion input.';
    END IF;

    UPDATE private.idempotency_records
    SET status = 'completed',
        response_status = p_response_status,
        response_body = p_response_body,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 6. CLAIM-OWNED FAILURE
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rewario_fail_idempotency(
    p_key_hash TEXT,
    p_request_hash TEXT,
    p_claim_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE private.idempotency_records
    SET status = 'failed',
        response_status = NULL,
        response_body = NULL,
        updated_at = pg_catalog.clock_timestamp()
    WHERE key_hash = p_key_hash
      AND request_hash = p_request_hash
      AND claim_token = p_claim_token
      AND status = 'processing'
      AND lease_expires_at > pg_catalog.clock_timestamp();

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Idempotency claim ownership was lost or expired.';
    END IF;

    RETURN TRUE;
END;
$function$;


-- ------------------------------------------------------------
-- 7. RESTRICT TABLES AND RPC EXECUTION
-- ------------------------------------------------------------

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    TO service_role;

REVOKE ALL ON FUNCTION public.rewario_consume_rate_limit(TEXT, INTEGER, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_claim_idempotency(TEXT, TEXT, TEXT, TEXT, UUID, BIGINT, INTEGER)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_complete_idempotency(TEXT, TEXT, UUID, INTEGER, JSONB)
    FROM PUBLIC;
REVOKE ALL ON FUNCTION public.rewario_fail_idempotency(TEXT, TEXT, UUID)
    FROM PUBLIC;

COMMENT ON TABLE private.rate_limit_buckets IS
'Private persistent fixed-window rate-limit buckets. Access only through restricted service-role RPC.';
COMMENT ON TABLE private.idempotency_records IS
'Private persistent idempotency records. Completed operations are retained and never silently reclaimed; stale processing leases can be safely reclaimed with a new claim token.';

COMMIT;

-- ============================================================
-- END OF MIGRATION 029
-- ============================================================
