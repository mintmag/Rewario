-- REWARIO
-- MIGRATION 113: KEEP SERVICE LAUNCH STATUS RPC PRIVATE
--
-- Customers consume the allowlisted service-status projection through the
-- public get-service-launch-status Edge Function. That Edge Function uses
-- service_role, so direct PostgREST execution by anon/authenticated is not
-- required and is removed here.
--
BEGIN;

REVOKE ALL ON FUNCTION public.get_service_launch_status()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_service_launch_status()
  TO service_role;

COMMIT;
