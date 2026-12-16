
-- ============================================================
-- REWARIO
-- MIGRATION 003
-- ROLES, PERMISSIONS AND ADMINISTRATIVE AUTHORITY
-- ============================================================

-- ============================================================
-- 1. ROLE CATALOGUE
-- ============================================================

CREATE TABLE IF NOT EXISTS public.app_roles (
    role_key TEXT PRIMARY KEY,
    role_name TEXT NOT NULL,
    description TEXT,
    is_system_role BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

-- ============================================================
-- 2. PERMISSION CATALOGUE
-- ============================================================

CREATE TABLE IF NOT EXISTS public.permissions (
    permission_key TEXT PRIMARY KEY,
    description TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

-- ============================================================
-- 3. ROLE-TO-PERMISSION MAPPING
-- ============================================================

CREATE TABLE IF NOT EXISTS public.role_permissions (
    role_key TEXT NOT NULL
        REFERENCES public.app_roles(role_key)
        ON DELETE CASCADE,

    permission_key TEXT NOT NULL
        REFERENCES public.permissions(permission_key)
        ON DELETE CASCADE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),

    PRIMARY KEY (role_key, permission_key)
);

-- ============================================================
-- 4. USER ROLE ASSIGNMENTS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.user_roles (
    user_id UUID NOT NULL
        REFERENCES auth.users(id)
        ON DELETE CASCADE,

    role_key TEXT NOT NULL
        REFERENCES public.app_roles(role_key)
        ON DELETE RESTRICT,

    scope_type TEXT NOT NULL DEFAULT 'global',

    scope_id TEXT NOT NULL DEFAULT '*',

    assigned_by UUID
        REFERENCES auth.users(id)
        ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),

    PRIMARY KEY (
        user_id,
        role_key,
        scope_type,
        scope_id
    ),

    CONSTRAINT user_roles_valid_scope_type
        CHECK (
            scope_type IN (
                'global',
                'country',
                'state',
                'city'
            )
        ),

    CONSTRAINT user_roles_valid_scope_id
        CHECK (
            (
                scope_type = 'global'
                AND scope_id = '*'
            )
            OR
            (
                scope_type <> 'global'
                AND scope_id <> '*'
                AND pg_catalog.length(scope_id) > 0
            )
        ),

    CONSTRAINT protected_roles_must_be_global
        CHECK (
            role_key NOT IN (
                'customer',
                'super_admin'
            )
            OR
            (
                scope_type = 'global'
                AND scope_id = '*'
            )
        )
);

-- Enforce a maximum of ONE Super Admin account.
CREATE UNIQUE INDEX IF NOT EXISTS
    user_roles_single_super_admin_idx
ON public.user_roles (role_key)
WHERE role_key = 'super_admin';

-- Improve role lookup performance.
CREATE INDEX IF NOT EXISTS
    user_roles_user_id_idx
ON public.user_roles (user_id);

CREATE INDEX IF NOT EXISTS
    user_roles_role_scope_idx
ON public.user_roles (
    role_key,
    scope_type,
    scope_id
);

-- ============================================================
-- 5. INDIVIDUAL DELEGATED USER PERMISSIONS
-- ============================================================

CREATE TABLE IF NOT EXISTS public.user_permissions (
    user_id UUID NOT NULL
        REFERENCES auth.users(id)
        ON DELETE CASCADE,

    permission_key TEXT NOT NULL
        REFERENCES public.permissions(permission_key)
        ON DELETE CASCADE,

    scope_type TEXT NOT NULL DEFAULT 'global',

    scope_id TEXT NOT NULL DEFAULT '*',

    granted_by UUID
        REFERENCES auth.users(id)
        ON DELETE SET NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),

    expires_at TIMESTAMPTZ,

    PRIMARY KEY (
        user_id,
        permission_key,
        scope_type,
        scope_id
    ),

    CONSTRAINT user_permissions_valid_scope_type
        CHECK (
            scope_type IN (
                'global',
                'country',
                'state',
                'city'
            )
        ),

    CONSTRAINT user_permissions_valid_scope_id
        CHECK (
            (
                scope_type = 'global'
                AND scope_id = '*'
            )
            OR
            (
                scope_type <> 'global'
                AND scope_id <> '*'
                AND pg_catalog.length(scope_id) > 0
            )
        ),

    CONSTRAINT user_permissions_valid_expiry
        CHECK (
            expires_at IS NULL
            OR expires_at > created_at
        )
);

CREATE INDEX IF NOT EXISTS
    user_permissions_user_id_idx
ON public.user_permissions (user_id);

CREATE INDEX IF NOT EXISTS
    user_permissions_permission_scope_idx
ON public.user_permissions (
    permission_key,
    scope_type,
    scope_id
);

CREATE INDEX IF NOT EXISTS
    user_permissions_expiry_idx
ON public.user_permissions (expires_at)
WHERE expires_at IS NOT NULL;

-- ============================================================
-- 6. SEED REWARIO SYSTEM ROLES
-- ============================================================

INSERT INTO public.app_roles (
    role_key,
    role_name,
    description,
    is_system_role
)
VALUES
(
    'customer',
    'Customer',
    'Standard Rewario customer account.',
    TRUE
),
(
    'super_admin',
    'Super Admin',
    'Sole platform-wide administrative authority.',
    TRUE
),
(
    'regional_admin',
    'Regional Administrator',
    'Manages authorised country, state or city operations.',
    TRUE
),
(
    'support_agent',
    'Support Agent',
    'Handles authorised customer-support operations.',
    TRUE
),
(
    'marketplace_manager',
    'Marketplace Manager',
    'Manages marketplace products, suppliers and promotions.',
    TRUE
),
(
    'fulfilment_manager',
    'Fulfilment Manager',
    'Manages physical gifting fulfilment and delivery operations.',
    TRUE
),
(
    'finance_manager',
    'Finance Manager',
    'Accesses authorised financial reporting functions.',
    TRUE
),
(
    'partner_manager',
    'Partner Manager',
    'Manages authorised Rewario partner-service operations.',
    TRUE
),
(
    'corporate_gifting_manager',
    'Corporate Gifting Manager',
    'Manages authorised corporate gifting operations.',
    TRUE
)
ON CONFLICT (role_key) DO NOTHING;

-- ============================================================
-- 7. SEED REWARIO PERMISSIONS
-- ============================================================

INSERT INTO public.permissions (
    permission_key,
    description
)
VALUES
(
    'view_admin_dashboard',
    'View the authorised administrative dashboard.'
),
(
    'manage_locations',
    'Manage authorised countries, states and cities.'
),
(
    'manage_regional_support',
    'Manage authorised regional support information.'
),
(
    'view_regional_reports',
    'View authorised regional operational reports.'
),
(
    'view_support_tickets',
    'View authorised customer-support tickets.'
),
(
    'manage_support_tickets',
    'Manage authorised customer-support tickets.'
),
(
    'manage_marketplace',
    'Manage marketplace products and catalogue entries.'
),
(
    'manage_suppliers',
    'Manage authorised marketplace suppliers.'
),
(
    'manage_surprise_orders',
    'Manage Rewario Surprises orders.'
),
(
    'manage_delivery',
    'Manage authorised fulfilment and delivery operations.'
),
(
    'manage_partner_services',
    'Manage approved partner-service operations.'
),
(
    'manage_corporate_gifting',
    'Manage corporate gifting operations.'
),
(
    'view_financial_reports',
    'View authorised financial and business reports.'
),
(
    'manage_pricing',
    'Manage authorised platform and service pricing.'
),
(
    'manage_promotions',
    'Manage authorised promotional campaigns.'
),
(
    'manage_rewards',
    'Manage authorised rewards and referral operations.'
),
(
    'manage_notifications',
    'Manage authorised notification operations.'
),
(
    'manage_gift_operations',
    'Manage authorised digital gift operations.'
),
(
    'manage_staff',
    'Manage staff accounts and administrative assignments.'
),
(
    'manage_roles',
    'Manage administrative roles and permissions.'
),
(
    'manage_platform_settings',
    'Manage platform-wide configuration settings.'
),
(
    'manage_payment_integrations',
    'Manage payment provider integrations and configurations.'
),
(
    'manage_security_settings',
    'Manage privileged platform security settings.'
),
(
    'view_audit_logs',
    'View administrative and security audit records.'
)
ON CONFLICT (permission_key) DO NOTHING;

-- ============================================================
-- 8. ASSIGN PERMISSIONS TO THE SUPER ADMIN ROLE
-- ============================================================

-- Super Admin receives every permission in the catalogue.
-- No user is automatically assigned the Super Admin role.

INSERT INTO public.role_permissions (
    role_key,
    permission_key
)
SELECT
    'super_admin',
    permission_key
FROM public.permissions
ON CONFLICT (role_key, permission_key) DO NOTHING;

-- ============================================================
-- 9. ASSIGN REGIONAL ADMIN PERMISSIONS
-- ============================================================

INSERT INTO public.role_permissions (
    role_key,
    permission_key
)
VALUES
(
    'regional_admin',
    'view_admin_dashboard'
),
(
    'regional_admin',
    'manage_locations'
),
(
    'regional_admin',
    'manage_regional_support'
),
(
    'regional_admin',
    'view_regional_reports'
)
ON CONFLICT (role_key, permission_key) DO NOTHING;

-- ============================================================
-- 10. ASSIGN SUPPORT AGENT PERMISSIONS
-- ============================================================

INSERT INTO public.role_permissions (
    role_key,
    permission_key
)
VALUES
(
    'support_agent',
    'view_admin_dashboard'
),
(
    'support_agent',
    'view_support_tickets'
),
(
    'support_agent',
    'manage_support_tickets'
)
ON CONFLICT (role_key, permission_key) DO NOTHING;

-- ============================================================
-- 11. ASSIGN MARKETPLACE MANAGER PERMISSIONS
-- ============================================================

INSERT INTO public.role_permissions (
    role_key,
    permission_key
)
VALUES
(
    'marketplace_manager',
    'view_admin_dashboard'
),
(
    'marketplace_manager',
    'manage_marketplace'
),
(
    'marketplace_manager',
    'manage_suppliers'
),
(
    'marketplace_manager',
    'manage_promotions'
)
ON CONFLICT (role_key, permission_key) DO NOTHING;

-- ============================================================
-- 12. ASSIGN FULFILMENT MANAGER PERMISSIONS
-- ============================================================

INSERT INTO public.role_permissions (
    role_key,
    permission_key
)
VALUES
(
    'fulfilment_manager',
    'view_admin_dashboard'
),
(
    'fulfilment_manager',
    'manage_surprise_orders'
),
(
    'fulfilment_manager',
    'manage_delivery'
)
ON CONFLICT (role_key, permission_key) DO NOTHING;

-- ============================================================
-- 13. ASSIGN FINANCE MANAGER PERMISSIONS
-- ============================================================

INSERT INTO public.role_permissions (
    role_key,
    permission_key
)
VALUES
(
    'finance_manager',
    'view_admin_dashboard'
),
(
    'finance_manager',
    'view_financial_reports'
)
ON CONFLICT (role_key, permission_key) DO NOTHING;

-- ============================================================
-- 14. ASSIGN PARTNER MANAGER PERMISSIONS
-- ============================================================

INSERT INTO public.role_permissions (
    role_key,
    permission_key
)
VALUES
(
    'partner_manager',
    'view_admin_dashboard'
),
(
    'partner_manager',
    'manage_partner_services'
)
ON CONFLICT (role_key, permission_key) DO NOTHING;

-- ============================================================
-- 15. ASSIGN CORPORATE GIFTING MANAGER PERMISSIONS
-- ============================================================

INSERT INTO public.role_permissions (
    role_key,
    permission_key
)
VALUES
(
    'corporate_gifting_manager',
    'view_admin_dashboard'
),
(
    'corporate_gifting_manager',
    'manage_corporate_gifting'
)
ON CONFLICT (role_key, permission_key) DO NOTHING;

-- ============================================================
-- 16. AUTOMATIC CUSTOMER ROLE ASSIGNMENT
-- ============================================================

CREATE OR REPLACE FUNCTION private.assign_default_customer_role()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN

    INSERT INTO public.user_roles (
        user_id,
        role_key,
        scope_type,
        scope_id
    )
    VALUES (
        NEW.id,
        'customer',
        'global',
        '*'
    )
    ON CONFLICT (
        user_id,
        role_key,
        scope_type,
        scope_id
    )
    DO NOTHING;

    RETURN NEW;

END;
$function$;

REVOKE ALL ON FUNCTION
    private.assign_default_customer_role()
FROM PUBLIC;

REVOKE ALL ON FUNCTION
    private.assign_default_customer_role()
FROM anon;

REVOKE ALL ON FUNCTION
    private.assign_default_customer_role()
FROM authenticated;

-- ============================================================
-- 17. CUSTOMER ROLE TRIGGER
-- ============================================================

DROP TRIGGER IF EXISTS
    on_auth_user_created_role
ON auth.users;

CREATE TRIGGER on_auth_user_created_role
AFTER INSERT ON auth.users
FOR EACH ROW
EXECUTE FUNCTION private.assign_default_customer_role();

-- ============================================================
-- 18. BACKFILL EXISTING CUSTOMER ACCOUNTS
-- ============================================================

-- Existing Auth users receive the standard customer role.
-- Existing administrative roles are NOT automatically created.

INSERT INTO public.user_roles (
    user_id,
    role_key,
    scope_type,
    scope_id
)
SELECT
    id,
    'customer',
    'global',
    '*'
FROM auth.users
ON CONFLICT (
    user_id,
    role_key,
    scope_type,
    scope_id
)
DO NOTHING;

-- ============================================================
-- 19. INTERNAL ROLE CHECK FUNCTION
-- ============================================================

CREATE OR REPLACE FUNCTION private.user_has_role(
    p_user_id UUID,
    p_role_key TEXT,
    p_scope_type TEXT DEFAULT 'global',
    p_scope_id TEXT DEFAULT '*'
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$

    SELECT EXISTS (
        SELECT 1
        FROM public.user_roles AS ur
        WHERE ur.user_id = p_user_id
          AND ur.role_key = p_role_key
          AND (
              (
                  ur.scope_type = 'global'
                  AND ur.scope_id = '*'
              )
              OR
              (
                  ur.scope_type = p_scope_type
                  AND ur.scope_id = p_scope_id
              )
          )
    );

$function$;

REVOKE ALL ON FUNCTION
    private.user_has_role(
        UUID,
        TEXT,
        TEXT,
        TEXT
    )
FROM PUBLIC;

REVOKE ALL ON FUNCTION
    private.user_has_role(
        UUID,
        TEXT,
        TEXT,
        TEXT
    )
FROM anon;

REVOKE ALL ON FUNCTION
    private.user_has_role(
        UUID,
        TEXT,
        TEXT,
        TEXT
    )
FROM authenticated;

GRANT EXECUTE ON FUNCTION
    private.user_has_role(
        UUID,
        TEXT,
        TEXT,
        TEXT
    )
TO service_role;

-- ============================================================
-- 20. ENABLE ROW LEVEL SECURITY
-- ============================================================

ALTER TABLE public.app_roles
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.permissions
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.role_permissions
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.user_roles
ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.user_permissions
ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- 21. RESTRICT DIRECT TABLE ACCESS
-- ============================================================

REVOKE ALL ON TABLE
    public.app_roles,
    public.permissions,
    public.role_permissions,
    public.user_roles,
    public.user_permissions
FROM PUBLIC;

REVOKE ALL ON TABLE
    public.app_roles,
    public.permissions,
    public.role_permissions,
    public.user_roles,
    public.user_permissions
FROM anon;

REVOKE ALL ON TABLE
    public.app_roles,
    public.permissions,
    public.role_permissions,
    public.user_roles,
    public.user_permissions
FROM authenticated;

-- Trusted server-side operations only.
GRANT ALL PRIVILEGES ON TABLE
    public.app_roles,
    public.permissions,
    public.role_permissions,
    public.user_roles,
    public.user_permissions
TO service_role;

-- ============================================================
-- 22. DATABASE DOCUMENTATION
-- ============================================================

COMMENT ON TABLE public.app_roles IS
'Rewario system role catalogue. Defines customer and administrative role types.';

COMMENT ON TABLE public.permissions IS
'Rewario permission catalogue containing individual platform capabilities.';

COMMENT ON TABLE public.role_permissions IS
'Defines the default permissions assigned to each system role.';

COMMENT ON TABLE public.user_roles IS
'Stores user role assignments with global, country, state or city scope. A unique partial index enforces a maximum of one Super Admin.';

COMMENT ON TABLE public.user_permissions IS
'Stores individually delegated permissions with optional regional scope and expiration.';

COMMENT ON FUNCTION private.user_has_role(
    UUID,
    TEXT,
    TEXT,
    TEXT
) IS
'Internal server-side role membership check. Supports global assignments and exact scope matching.';

COMMENT ON FUNCTION private.assign_default_customer_role() IS
'Automatically assigns the standard customer role when a new Supabase Auth user is created.';

-- ============================================================
-- END OF MIGRATION 003
-- REWARIO ROLES AND PERMISSIONS
-- ============================================================

