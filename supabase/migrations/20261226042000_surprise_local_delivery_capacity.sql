-- A local delivery zone is not orderable until operational capacity is explicitly confirmed.
ALTER TABLE public.surprise_delivery_zone_options
  ADD COLUMN IF NOT EXISTS capacity_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS capacity_confirmed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS capacity_confirmed_at TIMESTAMPTZ;

COMMENT ON COLUMN public.surprise_delivery_zone_options.capacity_confirmed IS
'Explicit operational confirmation that the state/city delivery option has reliable local capacity. Availability alone is not a capacity promise.';
