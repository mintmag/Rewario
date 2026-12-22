-- Stage 9.5.189 — Support SLA policy foundation and immutable ticket deadlines.
-- SLA durations are calendar minutes in this stage. Business-hours calendars,
-- pause/resume accounting and scheduled breach monitoring are separate follow-ups.
BEGIN;

CREATE TABLE IF NOT EXISTS public.support_sla_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  policy_code TEXT NOT NULL UNIQUE,
  policy_name TEXT NOT NULL,
  country_code CHAR(2),
  state_code TEXT,
  city_code TEXT,
  ticket_category TEXT,
  minimum_priority TEXT CHECK (
    minimum_priority IS NULL OR minimum_priority IN ('low','normal','high','urgent','critical')
  ),
  first_response_minutes INTEGER NOT NULL CHECK (first_response_minutes BETWEEN 1 AND 525600),
  resolution_minutes INTEGER NOT NULL CHECK (resolution_minutes BETWEEN 1 AND 525600),
  CONSTRAINT support_sla_resolution_not_shorter_than_response CHECK (resolution_minutes >= first_response_minutes),
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT support_sla_policy_scope_valid CHECK (
    (state_code IS NULL OR country_code IS NOT NULL)
    AND (city_code IS NULL OR state_code IS NOT NULL)
  ),
  CONSTRAINT support_sla_policy_code_valid CHECK (policy_code ~ '^[a-z0-9][a-z0-9_-]{2,63}$'),
  CONSTRAINT support_sla_policy_name_valid CHECK (length(btrim(policy_name)) BETWEEN 3 AND 120),
  CONSTRAINT support_sla_policy_category_valid CHECK (
    ticket_category IS NULL OR ticket_category IN (
      'account','payments','airtime_data','bill_payments','digital_gifts',
      'physical_surprises','marketplace','delivery','rewards','referrals',
      'travel','mobility','merchant','partner','corporate_gifting',
      'technical','complaint','suggestion','other'
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_support_sla_policies_match
ON public.support_sla_policies(
  is_active,country_code,state_code,city_code,ticket_category,minimum_priority
);

CREATE TABLE IF NOT EXISTS public.support_ticket_sla (
  ticket_id UUID PRIMARY KEY REFERENCES public.support_tickets(id) ON DELETE RESTRICT,
  policy_id UUID NOT NULL REFERENCES public.support_sla_policies(id) ON DELETE RESTRICT,
  first_response_due_at TIMESTAMPTZ NOT NULL,
  resolution_due_at TIMESTAMPTZ NOT NULL,
  first_response_met_at TIMESTAMPTZ,
  resolution_met_at TIMESTAMPTZ,
  first_response_breached_at TIMESTAMPTZ,
  resolution_breached_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT support_ticket_sla_deadlines_ordered CHECK (resolution_due_at >= first_response_due_at)
);

CREATE INDEX IF NOT EXISTS idx_support_ticket_sla_response_due
ON public.support_ticket_sla(first_response_due_at)
WHERE first_response_met_at IS NULL AND first_response_breached_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_support_ticket_sla_resolution_due
ON public.support_ticket_sla(resolution_due_at)
WHERE resolution_met_at IS NULL AND resolution_breached_at IS NULL;

ALTER TABLE public.support_sla_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_ticket_sla ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.support_sla_policies FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.support_ticket_sla FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.support_sla_policies TO service_role;
GRANT SELECT ON TABLE public.support_ticket_sla TO service_role;

CREATE OR REPLACE FUNCTION public.apply_support_ticket_sla_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_policy public.support_sla_policies%ROWTYPE;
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
      INSERT INTO public.support_ticket_sla(
        ticket_id,policy_id,first_response_due_at,resolution_due_at,
        first_response_met_at,resolution_met_at,created_at,updated_at
      ) VALUES (
        NEW.id,v_policy.id,
        NEW.created_at + pg_catalog.make_interval(mins => v_policy.first_response_minutes),
        NEW.created_at + pg_catalog.make_interval(mins => v_policy.resolution_minutes),
        NEW.first_response_at,NEW.resolved_at,pg_catalog.now(),pg_catalog.now()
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

REVOKE ALL ON FUNCTION public.apply_support_ticket_sla_snapshot() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS apply_support_ticket_sla_on_create ON public.support_tickets;
CREATE TRIGGER apply_support_ticket_sla_on_create
AFTER INSERT ON public.support_tickets
FOR EACH ROW EXECUTE FUNCTION public.apply_support_ticket_sla_snapshot();

DROP TRIGGER IF EXISTS apply_support_ticket_sla_on_milestone ON public.support_tickets;
CREATE TRIGGER apply_support_ticket_sla_on_milestone
AFTER UPDATE OF first_response_at, resolved_at ON public.support_tickets
FOR EACH ROW
WHEN (
  OLD.first_response_at IS DISTINCT FROM NEW.first_response_at
  OR OLD.resolved_at IS DISTINCT FROM NEW.resolved_at
)
EXECUTE FUNCTION public.apply_support_ticket_sla_snapshot();

COMMENT ON TABLE public.support_sla_policies IS
'Private support SLA policy definitions. Durations are calendar minutes; active policies apply only to newly created tickets.';
COMMENT ON TABLE public.support_ticket_sla IS
'Private immutable policy snapshots and ticket response/resolution deadlines. Breach timestamps are reserved for a later scheduled monitor.';
COMMENT ON FUNCTION public.apply_support_ticket_sla_snapshot() IS
'Applies the most specific active SLA policy to a new support ticket and records first-response/resolution milestones without exposing policy internals to customers.';

COMMIT;
