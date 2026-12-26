-- Configurable Surprises working calendar and server-calculated delivery estimates.
-- No dates or service levels are fabricated: a route without an active calendar
-- remains available for operational review but has no promised delivery window.

CREATE TABLE IF NOT EXISTS public.surprise_delivery_state_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  country_code CHAR(2) NOT NULL,
  state_code TEXT NOT NULL,
  timezone_name TEXT NOT NULL,
  working_days SMALLINT[] NOT NULL DEFAULT ARRAY[1,2,3,4,5]::SMALLINT[],
  order_cutoff_local TIME NOT NULL DEFAULT '12:00',
  preparation_minimum_business_days INTEGER NOT NULL DEFAULT 0 CHECK (preparation_minimum_business_days >= 0),
  preparation_maximum_business_days INTEGER NOT NULL DEFAULT 0 CHECK (preparation_maximum_business_days >= preparation_minimum_business_days),
  schedule_status TEXT NOT NULL DEFAULT 'draft' CHECK (schedule_status IN ('draft','active','paused')),
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  change_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT surprise_delivery_schedule_working_days_valid
    CHECK (cardinality(working_days) BETWEEN 1 AND 7 AND working_days <@ ARRAY[1,2,3,4,5,6,7]::SMALLINT[]),
  UNIQUE(country_code, state_code)
);

CREATE TABLE IF NOT EXISTS public.surprise_delivery_calendar_exceptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  country_code CHAR(2) NOT NULL,
  state_code TEXT NOT NULL,
  city_code TEXT,
  exception_date DATE NOT NULL,
  is_working_day BOOLEAN NOT NULL DEFAULT FALSE,
  exception_name TEXT NOT NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(country_code, state_code, city_code, exception_date)
);

ALTER TABLE public.surprise_orders
  ADD COLUMN IF NOT EXISTS delivery_estimate_earliest_date DATE,
  ADD COLUMN IF NOT EXISTS delivery_estimate_latest_date DATE,
  ADD COLUMN IF NOT EXISTS delivery_estimate_timezone TEXT,
  ADD COLUMN IF NOT EXISTS delivery_route_rule_id UUID REFERENCES public.surprise_delivery_route_rules(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS delivery_fee_quote_minor BIGINT CHECK (delivery_fee_quote_minor IS NULL OR delivery_fee_quote_minor >= 0),
  ADD COLUMN IF NOT EXISTS delivery_fee_quote_currency CHAR(3);

ALTER TABLE public.surprise_delivery_state_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.surprise_delivery_calendar_exceptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.surprise_delivery_state_schedules FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.surprise_delivery_calendar_exceptions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.surprise_delivery_state_schedules TO service_role;
GRANT ALL ON TABLE public.surprise_delivery_calendar_exceptions TO service_role;

CREATE INDEX IF NOT EXISTS surprise_delivery_calendar_lookup_idx
  ON public.surprise_delivery_calendar_exceptions(country_code, state_code, exception_date);

COMMENT ON TABLE public.surprise_delivery_state_schedules IS
'Private operational calendar for calculating physical Surprises preparation and delivery windows in each state. Only active, explicitly configured schedules may produce customer-facing date estimates.';
COMMENT ON TABLE public.surprise_delivery_calendar_exceptions IS
'State or city-specific public holidays, exceptional closures and approved working-day overrides used by the Surprises estimate calculator.';
