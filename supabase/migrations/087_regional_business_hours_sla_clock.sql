-- Stage 9.5.193 — regional business-hours SLA clocks and holiday-aware deadlines.
-- Existing policies remain calendar-minute policies unless explicitly opted in.
BEGIN;

ALTER TABLE public.support_sla_policies
  ADD COLUMN IF NOT EXISTS sla_clock_mode TEXT NOT NULL DEFAULT 'calendar_minutes'
  CHECK (sla_clock_mode IN ('calendar_minutes','business_minutes'));

ALTER TABLE public.support_ticket_sla
  ADD COLUMN IF NOT EXISTS sla_clock_mode TEXT NOT NULL DEFAULT 'calendar_minutes'
  CHECK (sla_clock_mode IN ('calendar_minutes','business_minutes')),
  ADD COLUMN IF NOT EXISTS regional_setting_id UUID
    REFERENCES public.regional_operating_settings(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS timezone_name TEXT;

COMMENT ON COLUMN public.support_sla_policies.sla_clock_mode IS
'Calendar-minute behavior remains the default. Business-minute policies use the ticket region operating hours, breaks and applicable holiday overrides.';
COMMENT ON COLUMN public.support_ticket_sla.sla_clock_mode IS
'Immutable clock-mode snapshot captured when the ticket SLA is created.';
COMMENT ON COLUMN public.support_ticket_sla.regional_setting_id IS
'Regional operating calendar snapshot used for business-minute deadline calculation.';

CREATE OR REPLACE FUNCTION private.support_sla_add_business_minutes(
  p_started_at TIMESTAMPTZ,
  p_minutes INTEGER,
  p_regional_setting_id UUID
)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_region public.regional_operating_settings%ROWTYPE;
  v_hours public.regional_support_hours%ROWTYPE;
  v_timezone TEXT;
  v_day DATE;
  v_day_index INTEGER := 0;
  v_remaining_seconds NUMERIC := p_minutes::NUMERIC * 60;
  v_open TIME;
  v_close TIME;
  v_break_start TIME;
  v_break_end TIME;
  v_holiday_type TEXT;
  v_holiday_open TIME;
  v_holiday_close TIME;
  v_interval_start TIMESTAMPTZ;
  v_interval_end TIMESTAMPTZ;
  v_segment_start TIMESTAMPTZ;
  v_segment_end TIMESTAMPTZ;
  v_available_seconds NUMERIC;
  v_segment RECORD;
BEGIN
  IF p_started_at IS NULL OR p_minutes IS NULL OR p_minutes < 1 OR p_regional_setting_id IS NULL THEN
    RAISE EXCEPTION 'A start time, positive duration and regional calendar are required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_region
  FROM public.regional_operating_settings
  WHERE id = p_regional_setting_id
    AND region_status = 'active'
    AND support_enabled = TRUE
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'An active regional support calendar is required for business-minute SLA policies.'
      USING ERRCODE = '22023';
  END IF;

  v_timezone := v_region.timezone_name;
  IF v_timezone IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = v_timezone
  ) THEN
    RAISE EXCEPTION 'The regional support calendar has an invalid time zone.'
      USING ERRCODE = '22023';
  END IF;

  v_day := (p_started_at AT TIME ZONE v_timezone)::DATE;

  WHILE v_day_index < 3660 LOOP
    v_day_index := v_day_index + 1;
    v_open := NULL;
    v_close := NULL;
    v_break_start := NULL;
    v_break_end := NULL;
    v_holiday_type := NULL;
    v_holiday_open := NULL;
    v_holiday_close := NULL;

    SELECT h.* INTO v_hours
    FROM public.regional_support_hours h
    WHERE h.regional_setting_id = p_regional_setting_id
      AND h.day_of_week = EXTRACT(DOW FROM v_day)::SMALLINT;

    IF FOUND AND v_hours.is_open THEN
      v_open := v_hours.opens_at;
      v_close := v_hours.closes_at;
      v_break_start := v_hours.break_starts_at;
      v_break_end := v_hours.break_ends_at;
    END IF;

    -- Most-specific active holiday wins: city, then state, then country.
    SELECT h.closure_type, h.opens_at, h.closes_at
      INTO v_holiday_type, v_holiday_open, v_holiday_close
    FROM public.regional_support_holidays h
    WHERE h.holiday_date = v_day
      AND h.holiday_status = 'active'
      AND h.country_code = v_region.country_code
      AND (h.state_code IS NULL OR h.state_code = v_region.state_code)
      AND (h.city_code IS NULL OR h.city_code = v_region.city_code)
    ORDER BY (h.city_code IS NOT NULL) DESC,
             (h.state_code IS NOT NULL) DESC
    LIMIT 1;

    IF v_holiday_type = 'full_day' THEN
      v_open := NULL;
      v_close := NULL;
    ELSIF v_holiday_type IN ('reduced_hours','special_hours') THEN
      v_open := v_holiday_open;
      v_close := v_holiday_close;
      v_break_start := NULL;
      v_break_end := NULL;
    END IF;

    IF v_open IS NOT NULL AND v_close IS NOT NULL AND v_open < v_close THEN
      IF v_break_start IS NOT NULL
         AND v_break_end IS NOT NULL
         AND v_break_start > v_open
         AND v_break_end < v_close THEN
        FOR v_segment IN
          SELECT v_open AS segment_open, v_break_start AS segment_close
          UNION ALL
          SELECT v_break_end, v_close
        LOOP
          v_interval_start := (v_day + v_segment.segment_open) AT TIME ZONE v_timezone;
          v_interval_end := (v_day + v_segment.segment_close) AT TIME ZONE v_timezone;
          v_segment_start := GREATEST(v_interval_start, p_started_at);
          IF v_interval_end > v_segment_start THEN
            v_available_seconds := EXTRACT(EPOCH FROM (v_interval_end - v_segment_start));
            IF v_remaining_seconds <= v_available_seconds THEN
              RETURN v_segment_start + pg_catalog.make_interval(secs => v_remaining_seconds::DOUBLE PRECISION);
            END IF;
            v_remaining_seconds := v_remaining_seconds - v_available_seconds;
          END IF;
        END LOOP;
      ELSE
        v_interval_start := (v_day + v_open) AT TIME ZONE v_timezone;
        v_interval_end := (v_day + v_close) AT TIME ZONE v_timezone;
        v_segment_start := GREATEST(v_interval_start, p_started_at);
        IF v_interval_end > v_segment_start THEN
          v_available_seconds := EXTRACT(EPOCH FROM (v_interval_end - v_segment_start));
          IF v_remaining_seconds <= v_available_seconds THEN
            RETURN v_segment_start + pg_catalog.make_interval(secs => v_remaining_seconds::DOUBLE PRECISION);
          END IF;
          v_remaining_seconds := v_remaining_seconds - v_available_seconds;
        END IF;
      END IF;
    END IF;

    v_day := v_day + 1;
  END LOOP;

  RAISE EXCEPTION 'The regional calendar could not accommodate the SLA duration within ten years.'
    USING ERRCODE = '22023';
END;
$$;

REVOKE ALL ON FUNCTION private.support_sla_add_business_minutes(TIMESTAMPTZ,INTEGER,UUID)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.apply_support_ticket_sla_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_policy public.support_sla_policies%ROWTYPE;
  v_timezone TEXT;
  v_first_due TIMESTAMPTZ;
  v_resolution_due TIMESTAMPTZ;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT p.* INTO v_policy
    FROM public.support_sla_policies p
    WHERE p.is_active = TRUE
      AND (p.country_code IS NULL OR p.country_code = NEW.country_code)
      AND (p.state_code IS NULL OR p.state_code = NEW.state_code)
      AND (p.city_code IS NULL OR p.city_code = NEW.city_code)
      AND (p.ticket_category IS NULL OR p.ticket_category = NEW.ticket_category)
      AND (
        p.minimum_priority IS NULL
        OR pg_catalog.array_position(
          ARRAY['low','normal','high','urgent','critical']::TEXT[], NEW.priority
        ) >= pg_catalog.array_position(
          ARRAY['low','normal','high','urgent','critical']::TEXT[], p.minimum_priority
        )
      )
    ORDER BY
      (p.city_code IS NOT NULL)::INTEGER DESC,
      (p.state_code IS NOT NULL)::INTEGER DESC,
      (p.country_code IS NOT NULL)::INTEGER DESC,
      (p.ticket_category IS NOT NULL)::INTEGER DESC,
      (p.minimum_priority IS NOT NULL)::INTEGER DESC,
      p.updated_at DESC,
      p.created_at ASC
    LIMIT 1;

    IF FOUND THEN
      IF v_policy.sla_clock_mode = 'business_minutes' THEN
        SELECT timezone_name INTO v_timezone
        FROM public.regional_operating_settings
        WHERE id = NEW.regional_setting_id
          AND region_status = 'active'
          AND support_enabled = TRUE;
        IF v_timezone IS NULL THEN
          RAISE EXCEPTION 'This ticket requires an active regional support calendar for its business-minute SLA.'
            USING ERRCODE = '22023';
        END IF;
        v_first_due := private.support_sla_add_business_minutes(
          NEW.created_at, v_policy.first_response_minutes, NEW.regional_setting_id
        );
        v_resolution_due := private.support_sla_add_business_minutes(
          NEW.created_at, v_policy.resolution_minutes, NEW.regional_setting_id
        );
      ELSE
        v_first_due := NEW.created_at + pg_catalog.make_interval(mins => v_policy.first_response_minutes);
        v_resolution_due := NEW.created_at + pg_catalog.make_interval(mins => v_policy.resolution_minutes);
      END IF;

      INSERT INTO public.support_ticket_sla(
        ticket_id,policy_id,first_response_due_at,resolution_due_at,
        first_response_met_at,resolution_met_at,sla_clock_mode,
        regional_setting_id,timezone_name,created_at,updated_at
      ) VALUES (
        NEW.id,v_policy.id,v_first_due,v_resolution_due,
        NEW.first_response_at,NEW.resolved_at,v_policy.sla_clock_mode,
        CASE WHEN v_policy.sla_clock_mode = 'business_minutes' THEN NEW.regional_setting_id ELSE NULL END,
        CASE WHEN v_policy.sla_clock_mode = 'business_minutes' THEN v_timezone ELSE NULL END,
        pg_catalog.now(),pg_catalog.now()
      )
      ON CONFLICT (ticket_id) DO NOTHING;
    END IF;
    RETURN NEW;
  END IF;

  UPDATE public.support_ticket_sla
  SET first_response_met_at = COALESCE(first_response_met_at, NEW.first_response_at),
      resolution_met_at = CASE
        WHEN NEW.resolved_at IS NULL THEN NULL
        ELSE COALESCE(resolution_met_at, NEW.resolved_at)
      END,
      updated_at = pg_catalog.now()
  WHERE ticket_id = NEW.id;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_support_ticket_sla_snapshot()
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION private.support_sla_add_business_minutes(TIMESTAMPTZ,INTEGER,UUID) IS
'Adds working-time seconds across the regional weekly schedule, configured breaks and most-specific active holiday override, using the regional time zone.';
COMMENT ON FUNCTION public.apply_support_ticket_sla_snapshot() IS
'Snapshots the selected support SLA policy. Calendar-minute policies retain elapsed-time deadlines; business-minute policies use the ticket region schedule and holiday calendar.';

COMMIT;
