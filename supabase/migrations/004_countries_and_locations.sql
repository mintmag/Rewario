
-- ============================================================
-- REWARIO
-- MIGRATION 004
-- COUNTRIES, STATES AND CITIES
-- ============================================================

-- ============================================================
-- 1. COUNTRIES TABLE
-- ============================================================

CREATE TABLE IF NOT EXISTS public.countries (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),

    iso2 CHAR(2) NOT NULL UNIQUE,

    iso3 CHAR(3) NOT NULL UNIQUE,

    name TEXT NOT NULL,

    official_name TEXT,

    phone_calling_code TEXT,

    currency_code CHAR(3),

    currency_symbol TEXT,

    default_timezone TEXT,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    is_default BOOLEAN NOT NULL DEFAULT FALSE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),

    CONSTRAINT countries_iso2_format
        CHECK (iso2 ~ '^[A-Z]{2}$'),

    CONSTRAINT countries_iso3_format
        CHECK (iso3 ~ '^[A-Z]{3}$'),

    CONSTRAINT countries_currency_format
        CHECK (
            currency_code IS NULL
            OR currency_code ~ '^[A-Z]{3}$'
        ),

    CONSTRAINT countries_name_not_empty
        CHECK (pg_catalog.length(pg_catalog.btrim(name)) > 0)
);

-- Only one country can be designated as the default country.
CREATE UNIQUE INDEX IF NOT EXISTS
    countries_single_default_idx
ON public.countries (is_default)
WHERE is_default = TRUE;

CREATE INDEX IF NOT EXISTS
    countries_active_idx
ON public.countries (name)
WHERE is_active = TRUE;


-- ============================================================
-- 2. STATES AND ADMINISTRATIVE REGIONS TABLE
-- ============================================================

CREATE TABLE IF NOT EXISTS public.states (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),

    country_id UUID NOT NULL
        REFERENCES public.countries(id)
        ON DELETE RESTRICT,

    code TEXT NOT NULL,

    name TEXT NOT NULL,

    slug TEXT NOT NULL,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),

    CONSTRAINT states_code_not_empty
        CHECK (pg_catalog.length(pg_catalog.btrim(code)) > 0),

    CONSTRAINT states_name_not_empty
        CHECK (pg_catalog.length(pg_catalog.btrim(name)) > 0),

    CONSTRAINT states_slug_not_empty
        CHECK (pg_catalog.length(pg_catalog.btrim(slug)) > 0),

    CONSTRAINT states_country_code_unique
        UNIQUE (country_id, code),

    CONSTRAINT states_country_name_unique
        UNIQUE (country_id, name),

    CONSTRAINT states_country_slug_unique
        UNIQUE (country_id, slug)
);

CREATE INDEX IF NOT EXISTS
    states_country_id_idx
ON public.states (country_id);

CREATE INDEX IF NOT EXISTS
    states_active_by_country_idx
ON public.states (country_id, name)
WHERE is_active = TRUE;


-- ============================================================
-- 3. CITIES TABLE
-- ============================================================

CREATE TABLE IF NOT EXISTS public.cities (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),

    state_id UUID NOT NULL
        REFERENCES public.states(id)
        ON DELETE RESTRICT,

    name TEXT NOT NULL,

    slug TEXT NOT NULL,

    postal_code TEXT,

    timezone TEXT,

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),

    CONSTRAINT cities_name_not_empty
        CHECK (pg_catalog.length(pg_catalog.btrim(name)) > 0),

    CONSTRAINT cities_slug_not_empty
        CHECK (pg_catalog.length(pg_catalog.btrim(slug)) > 0),

    CONSTRAINT cities_state_name_unique
        UNIQUE (state_id, name),

    CONSTRAINT cities_state_slug_unique
        UNIQUE (state_id, slug)
);

CREATE INDEX IF NOT EXISTS
    cities_state_id_idx
ON public.cities (state_id);

CREATE INDEX IF NOT EXISTS
    cities_active_by_state_idx
ON public.cities (state_id, name)
WHERE is_active = TRUE;


-- ============================================================
-- 4. UPDATED_AT TRIGGERS
-- ============================================================

DROP TRIGGER IF EXISTS
    countries_set_updated_at
ON public.countries;

CREATE TRIGGER countries_set_updated_at
BEFORE UPDATE ON public.countries
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS
    states_set_updated_at
ON public.states;

CREATE TRIGGER states_set_updated_at
BEFORE UPDATE ON public.states
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


DROP TRIGGER IF EXISTS
    cities_set_updated_at
ON public.cities;

CREATE TRIGGER cities_set_updated_at
BEFORE UPDATE ON public.cities
FOR EACH ROW
EXECUTE FUNCTION private.set_updated_at();


-- ============================================================
-- 5. SEED NIGERIA AS REWARIO'S INITIAL COUNTRY
-- ============================================================

INSERT INTO public.countries (
    iso2,
    iso3,
    name,
    official_name,
    phone_calling_code,
    currency_code,
    currency_symbol,
    default_timezone,
    is_active,
    is_default
)
VALUES (
    'NG',
    'NGA',
    'Nigeria',
    'Federal Republic of Nigeria',
    '+234',
    'NGN',
    '₦',
    'Africa/Lagos',
    TRUE,
    TRUE
)
ON CONFLICT (iso2) DO NOTHING;


-- ============================================================
-- 6. SEED NIGERIA'S 36 STATES AND FEDERAL CAPITAL TERRITORY
-- ============================================================

INSERT INTO public.states (
    country_id,
    code,
    name,
    slug
)
SELECT
    c.id,
    s.code,
    s.name,
    s.slug
FROM public.countries AS c
CROSS JOIN (
    VALUES
        ('NG-AB', 'Abia', 'abia'),
        ('NG-AD', 'Adamawa', 'adamawa'),
        ('NG-AK', 'Akwa Ibom', 'akwa-ibom'),
        ('NG-AN', 'Anambra', 'anambra'),
        ('NG-BA', 'Bauchi', 'bauchi'),
        ('NG-BY', 'Bayelsa', 'bayelsa'),
        ('NG-BE', 'Benue', 'benue'),
        ('NG-BO', 'Borno', 'borno'),
        ('NG-CR', 'Cross River', 'cross-river'),
        ('NG-DE', 'Delta', 'delta'),
        ('NG-EB', 'Ebonyi', 'ebonyi'),
        ('NG-ED', 'Edo', 'edo'),
        ('NG-EK', 'Ekiti', 'ekiti'),
        ('NG-EN', 'Enugu', 'enugu'),
        ('NG-FC', 'Federal Capital Territory', 'federal-capital-territory'),
        ('NG-GO', 'Gombe', 'gombe'),
        ('NG-IM', 'Imo', 'imo'),
        ('NG-JI', 'Jigawa', 'jigawa'),
        ('NG-KD', 'Kaduna', 'kaduna'),
        ('NG-KN', 'Kano', 'kano'),
        ('NG-KT', 'Katsina', 'katsina'),
        ('NG-KE', 'Kebbi', 'kebbi'),
        ('NG-KO', 'Kogi', 'kogi'),
        ('NG-KW', 'Kwara', 'kwara'),
        ('NG-LA', 'Lagos', 'lagos'),
        ('NG-NA', 'Nasarawa', 'nasarawa'),
        ('NG-NI', 'Niger', 'niger'),
        ('NG-OG', 'Ogun', 'ogun'),
        ('NG-ON', 'Ondo', 'ondo'),
        ('NG-OS', 'Osun', 'osun'),
        ('NG-OY', 'Oyo', 'oyo'),
        ('NG-PL', 'Plateau', 'plateau'),
        ('NG-RI', 'Rivers', 'rivers'),
        ('NG-SO', 'Sokoto', 'sokoto'),
        ('NG-TA', 'Taraba', 'taraba'),
        ('NG-YO', 'Yobe', 'yobe'),
        ('NG-ZA', 'Zamfara', 'zamfara')
) AS s(code, name, slug)
WHERE c.iso2 = 'NG'
ON CONFLICT (country_id, code) DO NOTHING;


-- ============================================================
-- 7. ENABLE ROW LEVEL SECURITY
-- ============================================================

ALTER TABLE public.countries
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.states
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.cities
ENABLE ROW LEVEL SECURITY;


-- ============================================================
-- 8. RESTRICT LOCATION WRITE ACCESS
-- ============================================================

REVOKE ALL ON TABLE
    public.countries,
    public.states,
    public.cities
FROM PUBLIC;

REVOKE ALL ON TABLE
    public.countries,
    public.states,
    public.cities
FROM anon;

REVOKE ALL ON TABLE
    public.countries,
    public.states,
    public.cities
FROM authenticated;


-- Customers and visitors may read location information.
GRANT SELECT ON TABLE
    public.countries,
    public.states,
    public.cities
TO anon, authenticated;


-- Trusted server-side operations can manage location records.
GRANT ALL PRIVILEGES ON TABLE
    public.countries,
    public.states,
    public.cities
TO service_role;


-- ============================================================
-- 9. COUNTRY READ POLICY
-- ============================================================

DROP POLICY IF EXISTS
    countries_public_read_active
ON public.countries;

CREATE POLICY countries_public_read_active
ON public.countries
FOR SELECT
TO anon, authenticated
USING (
    is_active = TRUE
);


-- ============================================================
-- 10. STATE READ POLICY
-- ============================================================

DROP POLICY IF EXISTS
    states_public_read_active
ON public.states;

CREATE POLICY states_public_read_active
ON public.states
FOR SELECT
TO anon, authenticated
USING (
    is_active = TRUE
    AND EXISTS (
        SELECT 1
        FROM public.countries AS c
        WHERE c.id = states.country_id
          AND c.is_active = TRUE
    )
);


-- ============================================================
-- 11. CITY READ POLICY
-- ============================================================

DROP POLICY IF EXISTS
    cities_public_read_active
ON public.cities;

CREATE POLICY cities_public_read_active
ON public.cities
FOR SELECT
TO anon, authenticated
USING (
    is_active = TRUE
    AND EXISTS (
        SELECT 1
        FROM public.states AS s
        INNER JOIN public.countries AS c
            ON c.id = s.country_id
        WHERE s.id = cities.state_id
          AND s.is_active = TRUE
          AND c.is_active = TRUE
    )
);


-- ============================================================
-- 12. DATABASE DOCUMENTATION
-- ============================================================

COMMENT ON TABLE public.countries IS
'Stores countries supported by Rewario, including ISO identifiers, currencies, calling codes and default time zones.';

COMMENT ON TABLE public.states IS
'Stores states and equivalent first-level administrative regions belonging to countries.';

COMMENT ON TABLE public.cities IS
'Stores cities belonging to states. City records can be populated progressively as Rewario expands.';

COMMENT ON COLUMN public.countries.is_default IS
'Identifies Rewario default launch country. Only one country can have this designation.';

COMMENT ON COLUMN public.states.code IS
'Administrative subdivision code, preferably following the ISO 3166-2 standard where available.';

COMMENT ON COLUMN public.cities.timezone IS
'Optional city-level time zone override. If empty, the country default time zone can be used.';


-- ============================================================
-- END OF MIGRATION 004
-- REWARIO COUNTRIES AND LOCATIONS
-- ============================================================

