-- Rewario Surprises: configurable global delivery policy and auditable route approvals.
-- The launch policy is same-state only. Inter-state delivery remains disabled until
-- the Global Super Admin explicitly changes policy and approves individual routes.

UPDATE public.app_roles
SET description = 'Sole worldwide platform authority with oversight across every country, state, province, region and city.'
WHERE role_key = 'super_admin';

INSERT INTO public.permissions (permission_key, description)
VALUES (
  'manage_surprise_delivery_policy',
  'Configure worldwide Rewario Surprises delivery policy, approve inter-state and cross-border routes, and change service coverage rules.'
)
ON CONFLICT (permission_key) DO UPDATE
SET description = EXCLUDED.description;

INSERT INTO public.role_permissions (role_key, permission_key)
VALUES ('super_admin', 'manage_surprise_delivery_policy')
ON CONFLICT (role_key, permission_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.surprise_delivery_policy_settings (
  country_code CHAR(2) PRIMARY KEY,
  policy_mode TEXT NOT NULL DEFAULT 'same_state_only'
    CHECK (policy_mode IN ('same_state_only', 'selected_inter_state_routes', 'nationwide', 'cross_border')),
  same_state_delivery_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  inter_state_delivery_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  cross_border_delivery_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  require_global_super_admin_approval BOOLEAN NOT NULL DEFAULT TRUE,
  policy_version INTEGER NOT NULL DEFAULT 1 CHECK (policy_version > 0),
  changed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  change_reason TEXT,
  CONSTRAINT surprise_delivery_policy_scope_consistent CHECK (
    (policy_mode = 'same_state_only' AND inter_state_delivery_enabled = FALSE AND cross_border_delivery_enabled = FALSE)
    OR (policy_mode = 'selected_inter_state_routes' AND inter_state_delivery_enabled = TRUE AND cross_border_delivery_enabled = FALSE)
    OR (policy_mode = 'nationwide' AND inter_state_delivery_enabled = TRUE AND cross_border_delivery_enabled = FALSE)
    OR (policy_mode = 'cross_border' AND inter_state_delivery_enabled = TRUE AND cross_border_delivery_enabled = TRUE)
  )
);

INSERT INTO public.surprise_delivery_policy_settings (
  country_code, policy_mode, same_state_delivery_enabled,
  inter_state_delivery_enabled, cross_border_delivery_enabled,
  require_global_super_admin_approval, policy_version, change_reason
)
VALUES ('NG', 'same_state_only', TRUE, FALSE, FALSE, TRUE, 1,
        'Initial operating policy: fulfil Surprises locally within the recipient state.')
ON CONFLICT (country_code) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.surprise_delivery_route_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  country_code CHAR(2) NOT NULL,
  route_type TEXT NOT NULL CHECK (route_type IN ('same_state', 'inter_state', 'cross_border')),
  origin_state_code TEXT,
  destination_state_code TEXT,
  route_status TEXT NOT NULL DEFAULT 'draft'
    CHECK (route_status IN ('draft', 'pending_global_approval', 'active', 'paused', 'retired')),
  capacity_status TEXT NOT NULL DEFAULT 'not_configured'
    CHECK (capacity_status IN ('not_configured', 'available', 'limited', 'paused')),
  delivery_fee_minor BIGINT CHECK (delivery_fee_minor IS NULL OR delivery_fee_minor >= 0),
  currency_code CHAR(3) NOT NULL,
  minimum_business_days INTEGER CHECK (minimum_business_days IS NULL OR minimum_business_days >= 0),
  maximum_business_days INTEGER CHECK (maximum_business_days IS NULL OR maximum_business_days >= 0),
  maximum_daily_orders INTEGER CHECK (maximum_daily_orders IS NULL OR maximum_daily_orders > 0),
  requires_global_super_admin_approval BOOLEAN NOT NULL DEFAULT TRUE,
  globally_approved BOOLEAN NOT NULL DEFAULT FALSE,
  approved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  effective_from TIMESTAMPTZ,
  effective_until TIMESTAMPTZ,
  operational_notes TEXT,
  policy_snapshot JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT surprise_route_state_shape CHECK (
    (route_type = 'same_state' AND origin_state_code IS NULL AND destination_state_code IS NOT NULL)
    OR (route_type = 'inter_state' AND origin_state_code IS NOT NULL AND destination_state_code IS NOT NULL
        AND origin_state_code <> destination_state_code)
    OR (route_type = 'cross_border' AND destination_state_code IS NULL)
  ),
  CONSTRAINT surprise_route_approval_shape CHECK (
    route_status <> 'active'
    OR (route_type = 'same_state' OR globally_approved = TRUE)
  ),
  CONSTRAINT surprise_route_approval_metadata CHECK (
    globally_approved = FALSE OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)
  ),
  CONSTRAINT surprise_route_days_valid CHECK (
    minimum_business_days IS NULL OR maximum_business_days IS NULL
    OR maximum_business_days >= minimum_business_days
  ),
  CONSTRAINT surprise_route_effective_window CHECK (
    effective_until IS NULL OR effective_from IS NULL OR effective_until > effective_from
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS surprise_delivery_route_rules_unique_idx
ON public.surprise_delivery_route_rules (
  country_code, route_type,
  COALESCE(origin_state_code, ''),
  COALESCE(destination_state_code, '')
);

CREATE INDEX IF NOT EXISTS surprise_delivery_route_rules_active_idx
ON public.surprise_delivery_route_rules(country_code, route_status, capacity_status);

CREATE TABLE IF NOT EXISTS public.surprise_delivery_policy_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  country_code CHAR(2) NOT NULL,
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK (action IN (
    'country_policy_changed', 'route_created', 'route_updated',
    'route_approved', 'route_paused', 'route_retired'
  )),
  previous_values JSONB NOT NULL DEFAULT '{}'::JSONB,
  new_values JSONB NOT NULL DEFAULT '{}'::JSONB,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.surprise_orders
  ADD COLUMN IF NOT EXISTS delivery_route_type TEXT
    CHECK (delivery_route_type IS NULL OR delivery_route_type IN ('same_state', 'inter_state', 'cross_border')),
  ADD COLUMN IF NOT EXISTS delivery_estimate_status TEXT NOT NULL DEFAULT 'not_calculated'
    CHECK (delivery_estimate_status IN ('not_calculated', 'pending_operational_review', 'estimated', 'confirmed', 'revised', 'unavailable')),
  ADD COLUMN IF NOT EXISTS delivery_estimate_earliest_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivery_estimate_latest_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivery_policy_version INTEGER,
  ADD COLUMN IF NOT EXISTS delivery_policy_snapshot JSONB NOT NULL DEFAULT '{}'::JSONB;

ALTER TABLE public.surprise_orders
  ADD CONSTRAINT surprise_order_delivery_estimate_window_valid
  CHECK (
    delivery_estimate_earliest_at IS NULL
    OR delivery_estimate_latest_at IS NULL
    OR delivery_estimate_latest_at >= delivery_estimate_earliest_at
  );

CREATE INDEX IF NOT EXISTS surprise_orders_delivery_estimate_idx
ON public.surprise_orders(delivery_estimate_status, delivery_estimate_latest_at);

ALTER TABLE public.surprise_delivery_policy_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.surprise_delivery_route_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.surprise_delivery_policy_audit ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.surprise_delivery_policy_settings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.surprise_delivery_route_rules FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.surprise_delivery_policy_audit FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.surprise_delivery_policy_settings TO service_role;
GRANT ALL ON TABLE public.surprise_delivery_route_rules TO service_role;
GRANT ALL ON TABLE public.surprise_delivery_policy_audit TO service_role;

COMMENT ON TABLE public.surprise_delivery_policy_settings IS
'Country-level Surprises delivery policy. Launch defaults to same-state delivery; worldwide Super Admin can authorise broader scopes after operational review.';
COMMENT ON TABLE public.surprise_delivery_route_rules IS
'Explicit local, inter-state or cross-border Surprises routes with operational capacity, charges, estimates and Global Super Admin approval.';
COMMENT ON TABLE public.surprise_delivery_policy_audit IS
'Immutable-style audit history for changes to worldwide Surprises delivery policy and route approvals.';
