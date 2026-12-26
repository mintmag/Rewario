-- Audit explicit local delivery-zone capacity activation and pause actions.
ALTER TABLE public.surprise_delivery_policy_audit
  DROP CONSTRAINT IF EXISTS surprise_delivery_policy_audit_action_check;
ALTER TABLE public.surprise_delivery_policy_audit
  ADD CONSTRAINT surprise_delivery_policy_audit_action_check
  CHECK (action IN (
    'country_policy_changed', 'route_created', 'route_updated',
    'route_approved', 'route_paused', 'route_retired',
    'calendar_updated', 'local_capacity_updated'
  ));
