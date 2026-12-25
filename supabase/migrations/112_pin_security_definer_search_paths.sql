-- REWARIO
-- MIGRATION 112: PIN EMPTY SEARCH PATH ON LEGACY SECURITY DEFINER RPCS
--
-- The affected functions already schema-qualify application tables and use
-- PostgreSQL built-ins. An empty search_path removes public/temporary-schema
-- object-shadowing from their privileged execution context.
--
BEGIN;

ALTER FUNCTION public.consume_service_media_verification_challenge(UUID, TEXT)
  SET search_path = '';

ALTER FUNCTION public.decide_pricing_rule_change(UUID, UUID, TEXT, TEXT)
  SET search_path = '';

ALTER FUNCTION public.decide_pricing_rule_revision(UUID, UUID, TEXT, TEXT)
  SET search_path = '';

ALTER FUNCTION public.submit_pricing_rule_change(UUID, JSONB)
  SET search_path = '';

ALTER FUNCTION public.submit_pricing_rule_revision(UUID, UUID, JSONB)
  SET search_path = '';

COMMIT;
