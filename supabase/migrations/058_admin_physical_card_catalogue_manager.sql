-- ============================================================
-- REWARIO — STAGE 9.5.89
-- Admin physical-card catalogue governance and production readiness.
-- No catalogue entries, dimensions, supplier data or prices are seeded.
-- ============================================================

INSERT INTO public.permissions (permission_key, description)
VALUES (
  'manage_physical_card_catalogue',
  'Manage physical card design publication, verified print readiness and customer-selectable print options.'
)
ON CONFLICT (permission_key) DO NOTHING;

-- Deliberately grant this new high-impact permission only to super_admin.
INSERT INTO public.role_permissions (role_key, permission_key)
VALUES ('super_admin', 'manage_physical_card_catalogue')
ON CONFLICT (role_key, permission_key) DO NOTHING;

ALTER TABLE public.surprise_print_specifications
  ADD COLUMN IF NOT EXISTS production_ready boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS production_readiness_note text,
  ADD COLUMN IF NOT EXISTS production_ready_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS production_ready_at timestamptz;

ALTER TABLE public.surprise_print_specifications
  DROP CONSTRAINT IF EXISTS surprise_print_specifications_production_readiness_check;

ALTER TABLE public.surprise_print_specifications
  ADD CONSTRAINT surprise_print_specifications_production_readiness_check
  CHECK (
    (production_ready = false AND production_ready_by IS NULL AND production_ready_at IS NULL AND production_readiness_note IS NULL)
    OR
    (production_ready = true
      AND production_ready_by IS NOT NULL
      AND production_ready_at IS NOT NULL
      AND production_readiness_note IS NOT NULL
      AND pg_catalog.length(pg_catalog.btrim(production_readiness_note)) >= 20
      AND pg_catalog.length(production_readiness_note) <= 2000)
  );

COMMENT ON COLUMN public.surprise_print_specifications.production_ready IS
'Administrative attestation that the configured dimensions, materials, finishing and production capability have been verified with an actual fulfilment provider. False by default.';

CREATE TABLE IF NOT EXISTS public.physical_card_catalogue_admin_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  action_code text NOT NULL CHECK (action_code IN (
    'specification_readiness_enabled',
    'specification_readiness_disabled',
    'print_option_visibility_enabled',
    'print_option_visibility_disabled',
    'design_published',
    'design_unpublished'
  )),
  target_type text NOT NULL CHECK (target_type IN ('specification','print_option','design')),
  target_id uuid NOT NULL,
  reason text NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(reason)) BETWEEN 1 AND 2000),
  request_id text,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

CREATE INDEX IF NOT EXISTS physical_card_catalogue_admin_events_target_idx
  ON public.physical_card_catalogue_admin_events (target_type, target_id, created_at DESC);

ALTER TABLE public.physical_card_catalogue_admin_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.physical_card_catalogue_admin_events FROM anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.physical_card_catalogue_admin_events TO service_role;

COMMENT ON TABLE public.physical_card_catalogue_admin_events IS
'Append-only server-written audit trail for privileged physical card catalogue governance actions.';

