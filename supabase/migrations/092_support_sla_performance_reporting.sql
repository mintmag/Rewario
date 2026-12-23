-- Stage 9.5.198 — private, bounded support SLA performance reporting.
BEGIN;

CREATE INDEX IF NOT EXISTS idx_support_tickets_created_at_report
 ON public.support_tickets(created_at);
CREATE INDEX IF NOT EXISTS idx_support_ticket_events_sla_report
 ON public.support_ticket_events(created_at,event_type)
 WHERE event_type IN (
  'sla_first_response_breached','sla_resolution_breached',
  'sla_first_response_warning','sla_resolution_warning'
 );

CREATE OR REPLACE FUNCTION public.admin_support_sla_performance_report(
 p_actor_user_id UUID,
 p_from TIMESTAMPTZ,
 p_to TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=''
AS $$
DECLARE
 v_summary JSONB;
 v_daily JSONB;
BEGIN
 IF p_actor_user_id IS NULL OR p_from IS NULL OR p_to IS NULL
   OR p_from>=p_to OR p_to>pg_catalog.now()+INTERVAL '1 day'
   OR p_to-p_from>INTERVAL '90 days' THEN
  RAISE EXCEPTION 'Choose a valid reporting period of no more than 90 days.' USING ERRCODE='22023';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.user_roles
   WHERE user_id=p_actor_user_id AND role_key='super_admin'
    AND scope_type='global' AND scope_id='*') THEN
  RAISE EXCEPTION 'Only the global Super Admin can view platform-wide SLA reports.' USING ERRCODE='42501';
 END IF;

 WITH selected AS (
  SELECT t.id,t.created_at,t.first_response_at,t.resolved_at,t.ticket_status,
   s.first_response_met_at,s.resolution_met_at,
   s.first_response_breached_at,s.resolution_breached_at
  FROM public.support_tickets t
  LEFT JOIN public.support_ticket_sla s ON s.ticket_id=t.id
  WHERE t.created_at>=p_from AND t.created_at<p_to
 ), counts AS (
  SELECT count(*)::BIGINT AS tickets_total,
   count(*) FILTER(WHERE first_response_met_at IS NOT NULL)::BIGINT AS first_response_met,
   count(*) FILTER(WHERE first_response_breached_at IS NOT NULL)::BIGINT AS first_response_breached,
   count(*) FILTER(WHERE resolution_met_at IS NOT NULL)::BIGINT AS resolution_met,
   count(*) FILTER(WHERE resolution_breached_at IS NOT NULL)::BIGINT AS resolution_breached,
   count(*) FILTER(WHERE ticket_status NOT IN ('resolved','closed','cancelled'))::BIGINT AS currently_open,
   round(avg(EXTRACT(EPOCH FROM(first_response_at-created_at))/60.0)
    FILTER(WHERE first_response_at IS NOT NULL)::NUMERIC,2) AS avg_first_response_minutes,
   round(avg(EXTRACT(EPOCH FROM(resolved_at-created_at))/60.0)
    FILTER(WHERE resolved_at IS NOT NULL)::NUMERIC,2) AS avg_resolution_minutes,
   count(*) FILTER(WHERE first_response_met_at IS NOT NULL OR first_response_breached_at IS NOT NULL
     OR resolution_met_at IS NOT NULL OR resolution_breached_at IS NOT NULL)::BIGINT AS sla_tracked
  FROM selected
 ), events AS (
  SELECT count(*) FILTER(WHERE event_type='sla_first_response_warning')::BIGINT AS first_response_warnings,
   count(*) FILTER(WHERE event_type='sla_resolution_warning')::BIGINT AS resolution_warnings
  FROM public.support_ticket_events e
  JOIN public.support_tickets t ON t.id=e.ticket_id
  WHERE t.created_at>=p_from AND t.created_at<p_to
    AND e.created_at>=p_from AND e.created_at<p_to
 ), pauses AS (
  SELECT count(DISTINCT p.ticket_id)::BIGINT AS currently_paused
  FROM public.support_ticket_sla_pauses p
  JOIN public.support_tickets t ON t.id=p.ticket_id
  WHERE t.created_at>=p_from AND t.created_at<p_to AND p.resumed_at IS NULL
 )
 SELECT to_jsonb(c)||jsonb_build_object(
  'first_response_warnings',e.first_response_warnings,
  'resolution_warnings',e.resolution_warnings,
  'currently_paused',p.currently_paused
 ) INTO v_summary FROM counts c CROSS JOIN events e CROSS JOIN pauses p;

 WITH daily AS (
  SELECT (t.created_at AT TIME ZONE 'Africa/Lagos')::DATE AS report_day,
   count(*)::BIGINT AS tickets,
   count(*) FILTER(WHERE s.first_response_breached_at IS NOT NULL)::BIGINT AS first_response_breaches,
   count(*) FILTER(WHERE s.resolution_breached_at IS NOT NULL)::BIGINT AS resolution_breaches
  FROM public.support_tickets t
  LEFT JOIN public.support_ticket_sla s ON s.ticket_id=t.id
  WHERE t.created_at>=p_from AND t.created_at<p_to
  GROUP BY 1
 )
 SELECT COALESCE(jsonb_agg(jsonb_build_object(
  'date',report_day,'tickets',tickets,
  'first_response_breaches',first_response_breaches,
  'resolution_breaches',resolution_breaches
 ) ORDER BY report_day),'[]'::JSONB) INTO v_daily FROM daily;

 RETURN jsonb_build_object('from',p_from,'to',p_to,'timezone','Africa/Lagos',
  'summary',COALESCE(v_summary,'{}'::JSONB),'daily',COALESCE(v_daily,'[]'::JSONB),
  'generated_at',pg_catalog.now());
END;
$$;

REVOKE ALL ON FUNCTION public.admin_support_sla_performance_report(UUID,TIMESTAMPTZ,TIMESTAMPTZ)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_support_sla_performance_report(UUID,TIMESTAMPTZ,TIMESTAMPTZ)
 TO service_role;

COMMENT ON FUNCTION public.admin_support_sla_performance_report(UUID,TIMESTAMPTZ,TIMESTAMPTZ) IS
 'Global Super Admin-only, read-only aggregate support SLA report, bounded to 90 days and excluding customer message content and identifiers.';

COMMIT;
