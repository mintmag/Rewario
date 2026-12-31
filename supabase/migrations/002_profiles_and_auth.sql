
-- ============================================================
-- REWARIO
-- MIGRATION 002: CUSTOMER PROFILES AND AUTHENTICATION
-- ============================================================
--
-- Establishes:
-- 1. Customer profile records.
-- 2. Supabase Auth account relationships.
-- 3. Automatic profile creation after registration.
-- 4. Profile timestamp management.
-- 5. Customer profile Row Level Security.
-- 6. Restricted customer profile update permissions.
--
-- Supabase Auth remains responsible for credentials,
-- password management, authentication and sessions.
--
-- ============================================================


-- ============================================================
-- 1. CREATE CUSTOMER PROFILES TABLE
-- ============================================================

CREATE TABLE IF NOT EXISTS public.profiles (

    id UUID PRIMARY KEY
        REFERENCES auth.users(id)
        ON DELETE CASCADE,

    first_name VARCHAR(80),

    last_name VARCHAR(80),

    display_name VARCHAR(120),

    phone_e164 VARCHAR(20),

    avatar_url TEXT,

    preferred_language VARCHAR(12)
        NOT NULL DEFAULT 'en',

    time_zone VARCHAR(64)
        NOT NULL DEFAULT 'Africa/Lagos',

    created_at TIMESTAMPTZ
        NOT NULL DEFAULT pg_catalog.now(),

    updated_at TIMESTAMPTZ
        NOT NULL DEFAULT pg_catalog.now(),

    CONSTRAINT profiles_first_name_length
        CHECK (
            first_name IS NULL
            OR pg_catalog.char_length(first_name) <= 80
        ),

    CONSTRAINT profiles_last_name_length
        CHECK (
            last_name IS NULL
            OR pg_catalog.char_length(last_name) <= 80
        ),

    CONSTRAINT profiles_display_name_length
        CHECK (
            display_name IS NULL
            OR pg_catalog.char_length(display_name) <= 120
        ),

    CONSTRAINT profiles_phone_e164_length
        CHECK (
            phone_e164 IS NULL
            OR pg_catalog.char_length(phone_e164) BETWEEN 7 AND 20
        )

);


-- ============================================================
-- 2. CREATE AUTOMATIC PROFILE CREATION FUNCTION
-- ============================================================

CREATE OR REPLACE FUNCTION private.handle_new_user()
RETURNS TRIGGER

LANGUAGE plpgsql

SECURITY DEFINER

SET search_path = ''

AS $function$

DECLARE

    metadata_first_name TEXT;

    metadata_last_name TEXT;

    metadata_display_name TEXT;

BEGIN

    metadata_first_name :=
        NULLIF(
            pg_catalog.btrim(
                NEW.raw_user_meta_data ->> 'first_name'
            ),
            ''
        );

    metadata_last_name :=
        NULLIF(
            pg_catalog.btrim(
                NEW.raw_user_meta_data ->> 'last_name'
            ),
            ''
        );

    metadata_display_name :=
        NULLIF(
            pg_catalog.btrim(
                NEW.raw_user_meta_data ->> 'display_name'
            ),
            ''
        );


    INSERT INTO public.profiles (

        id,

        first_name,

        last_name,

        display_name

    )

    VALUES (

        NEW.id,

        LEFT(metadata_first_name, 80),

        LEFT(metadata_last_name, 80),

        LEFT(
            COALESCE(
                metadata_display_name,
                NULLIF(
                    pg_catalog.concat_ws(
                        ' ',
                        metadata_first_name,
                        metadata_last_name
                    ),
                    ''
                )
            ),
            120
        )

    )

    ON CONFLICT (id) DO NOTHING;


    RETURN NEW;

END;

$function$;


-- ============================================================
-- 3. RESTRICT PROFILE CREATION FUNCTION ACCESS
-- ============================================================

REVOKE ALL ON FUNCTION private.handle_new_user()
FROM PUBLIC;

REVOKE ALL ON FUNCTION private.handle_new_user()
FROM anon;

REVOKE ALL ON FUNCTION private.handle_new_user()
FROM authenticated;


-- ============================================================
-- 4. CONNECT PROFILE CREATION TO SUPABASE AUTH
-- ============================================================

DROP TRIGGER IF EXISTS
    on_auth_user_created
ON auth.users;


CREATE TRIGGER on_auth_user_created

AFTER INSERT ON auth.users

FOR EACH ROW

EXECUTE FUNCTION private.handle_new_user();


-- ============================================================
-- 5. ENABLE ROW LEVEL SECURITY
-- ============================================================

ALTER TABLE public.profiles
ENABLE ROW LEVEL SECURITY;


-- ============================================================
-- 6. REMOVE UNNECESSARY DEFAULT ACCESS
-- ============================================================

REVOKE ALL ON TABLE public.profiles
FROM PUBLIC;

REVOKE ALL ON TABLE public.profiles
FROM anon;

REVOKE ALL ON TABLE public.profiles
FROM authenticated;


-- ============================================================
-- 7. GRANT CUSTOMER PROFILE PERMISSIONS
-- ============================================================

GRANT SELECT ON TABLE public.profiles
TO authenticated;


GRANT UPDATE (

    first_name,

    last_name,

    display_name,

    phone_e164,

    avatar_url,

    preferred_language,

    time_zone

)

ON TABLE public.profiles
TO authenticated;


-- Supabase service_role is reserved for trusted backend
-- operations and is not to be exposed to browser clients.

GRANT ALL ON TABLE public.profiles
TO service_role;


-- ============================================================
-- 8. CUSTOMER PROFILE READ POLICY
-- ============================================================

CREATE POLICY "Customers can view their own profiles"

ON public.profiles

FOR SELECT

TO authenticated

USING (

    (SELECT auth.uid()) = id

);


-- ============================================================
-- 9. CUSTOMER PROFILE UPDATE POLICY
-- ============================================================

CREATE POLICY "Customers can update their own profiles"

ON public.profiles

FOR UPDATE

TO authenticated

USING (

    (SELECT auth.uid()) = id

)

WITH CHECK (

    (SELECT auth.uid()) = id

);


-- ============================================================
-- 10. ATTACH UPDATED_AT TRIGGER
-- ============================================================

CREATE TRIGGER set_profiles_updated_at

BEFORE UPDATE ON public.profiles

FOR EACH ROW

EXECUTE FUNCTION private.set_updated_at();


-- ============================================================
-- 11. DATABASE DOCUMENTATION
-- ============================================================

COMMENT ON TABLE public.profiles IS

'Rewario customer profiles linked directly to Supabase Auth accounts.';


COMMENT ON COLUMN public.profiles.id IS

'UUID shared with the corresponding Supabase Auth user account.';


COMMENT ON COLUMN public.profiles.phone_e164 IS

'Customer contact phone number stored in international E.164 format when available.';


COMMENT ON COLUMN public.profiles.avatar_url IS

'Reference to the customer profile image stored in an approved media location.';


COMMENT ON COLUMN public.profiles.preferred_language IS

'Customer preferred interface language.';


COMMENT ON COLUMN public.profiles.time_zone IS

'Customer preferred time zone for scheduling and notifications.';


-- ============================================================
-- END OF MIGRATION 002
-- ============================================================

