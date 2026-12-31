-- Stage 9.5.196 — idempotent staff-only support SLA breach notifications.
-- Customer accounts are deliberately excluded from the recipient query.
BEGIN;

CREATE TABLE IF NOT EXISTS public.support_sla_notification_policies (
  event_type TEXT PRIMARY KEY CHECK (event_type IN (
    'sla_first_response_breached','sla_resolution_breached'
  )),
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  notify_assigned_staff BOOLEAN NOT NULL DEFAULT TRUE,
  notify_team_leads BOOLEAN NOT NULL DEFAULT TRUE,
  notify_global_super_admins BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

ALTER TABLE public.support_sla_notification_policies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.support_sla_notification_policies FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON TABLE public.support_sla_notification_policies TO service_role;

INSERT INTO public.support_sla_notification_policies(event_type)
VALUES ('sla_first_response_breached'),('sla_resolution_breached')
ON CONFLICT (event_type) DO NOTHING;

-- The event UUID is the durable idempotency key for each recipient's inbox row.
ALTER TABLE public.notification_inbox
  ADD COLUMN IF NOT EXISTS source_event_id UUID
  REFERENCES public.support_ticket_events(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_inbox_source_event_recipient
ON public.notification_inbox(source_event_id,user_id)
WHERE source_event_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.notify_support_sla_breach_staff_only()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_policy public.support_sla_notification_policies%ROWTYPE;
  v_ticket public.support_tickets%ROWTYPE;
  v_title TEXT;
  v_message TEXT;
BEGIN
  IF NEW.event_type NOT IN ('sla_first_response_breached','sla_resolution_breached') THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_policy
  FROM public.support_sla_notification_policies
  WHERE event_type=NEW.event_type;

  IF NOT FOUND OR NOT v_policy.is_enabled THEN RETURN NEW; END IF;

  SELECT * INTO v_ticket
  FROM public.support_tickets
  WHERE id=NEW.ticket_id;

  IF NOT FOUND THEN RETURN NEW; END IF;

  v_title := CASE NEW.event_type
    WHEN 'sla_first_response_breached' THEN 'First-response deadline missed'
    ELSE 'Resolution deadline missed'
  END;
  v_message := 'Support ticket ' || v_ticket.ticket_reference ||
    ' has exceeded its ' ||
    CASE NEW.event_type
      WHEN 'sla_first_response_breached' THEN 'first-response'
      ELSE 'resolution'
    END || ' service deadline. Please review the support queue.';

  WITH recipients AS (
    -- The currently assigned individual, when one exists.
    SELECT a.assigned_user_id AS user_id
    FROM public.support_ticket_assignments a
    WHERE a.ticket_id=NEW.ticket_id
      AND a.assignment_status='active'
      AND a.assigned_user_id IS NOT NULL
      AND v_policy.notify_assigned_staff

    UNION

    -- Active members of the assigned team; team leads are independently
    -- selectable, while ordinary members are covered by assigned-staff mode.
    SELECT m.user_id
    FROM public.regional_support_team_members m
    WHERE m.team_id=v_ticket.assigned_team_id
      AND m.member_status='active'
      AND (
        (v_policy.notify_assigned_staff AND m.member_role<>'team_lead')
        OR (v_policy.notify_team_leads AND m.member_role='team_lead')
      )

    UNION

    -- Global Super Admins receive oversight notifications when enabled.
    SELECT ur.user_id
    FROM public.user_roles ur
    WHERE ur.role_key='super_admin'
      AND ur.scope_type='global'
      AND ur.scope_id='*'
      AND v_policy.notify_global_super_admins
  )
  INSERT INTO public.notification_inbox(
    user_id,title,message,category,action_url,
    related_entity_type,related_entity_id,source_event_id,created_at
  )
  SELECT DISTINCT r.user_id,v_title,v_message,'support_sla',
    '/admin/support/?ticket='||NEW.ticket_id::TEXT,
    'support_ticket',NEW.ticket_id,NEW.id,COALESCE(NEW.created_at,pg_catalog.now())
  FROM recipients r
  JOIN public.profiles p ON p.id=r.user_id
  WHERE r.user_id IS NOT NULL
  ON CONFLICT (source_event_id,user_id)
    WHERE source_event_id IS NOT NULL
  DO NOTHING;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_support_sla_breach_staff_only()
FROM PUBLIC,anon,authenticated,service_role;

DROP TRIGGER IF EXISTS notify_support_sla_breach_staff_only
ON public.support_ticket_events;
CREATE TRIGGER notify_support_sla_breach_staff_only
AFTER INSERT ON public.support_ticket_events
FOR EACH ROW
EXECUTE FUNCTION public.notify_support_sla_breach_staff_only();

COMMENT ON TABLE public.support_sla_notification_policies IS
  'Staff-only in-app notification controls for first-response and resolution SLA breaches. Customer delivery is not supported by this policy.';
COMMENT ON FUNCTION public.notify_support_sla_breach_staff_only() IS
  'Creates idempotent in-app notifications for assigned support staff, active team leads and global Super Admins; never targets ticket customers.';

COMMIT;
