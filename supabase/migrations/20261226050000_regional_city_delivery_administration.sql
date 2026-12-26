-- Regional administrators may manage only their assigned local Surprises delivery operations.
-- Global policy and inter-state route governance remain Global Super Admin-only.

INSERT INTO public.role_permissions (role_key, permission_key)
VALUES ('regional_admin', 'manage_delivery')
ON CONFLICT (role_key, permission_key) DO NOTHING;

-- A state can have a general calendar, while a city can override it with
-- its own city-wide operating calendar. "*" means the state-wide default.
ALTER TABLE public.surprise_delivery_state_schedules
  ADD COLUMN IF NOT EXISTS city_code TEXT NOT NULL DEFAULT '*';

ALTER TABLE public.surprise_delivery_state_schedules
  DROP CONSTRAINT IF EXISTS surprise_delivery_state_schedules_country_code_state_code_key;

CREATE UNIQUE INDEX IF NOT EXISTS surprise_delivery_schedule_location_uidx
  ON public.surprise_delivery_state_schedules(country_code, state_code, city_code);

COMMENT ON COLUMN public.surprise_delivery_state_schedules.city_code IS
'City-wide Surprises operating calendar. "*" is the state-wide fallback; a real city code overrides the fallback for that city.';
