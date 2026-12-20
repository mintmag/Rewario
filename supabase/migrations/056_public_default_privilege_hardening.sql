BEGIN;

-- Rewario-owned migrations run as postgres. Remove broad automatic grants
-- from future public objects; workflows receive only explicit grants.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon, authenticated, service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM anon, authenticated, service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON FUNCTIONS FROM anon, authenticated, service_role;

-- PostgreSQL grants EXECUTE on newly-created functions to PUBLIC by default.
-- This owner-wide revoke is required because a schema-scoped revoke does not
-- remove a global default ACL. Private helpers must receive deliberate grants.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- Migration 047 created this SECURITY DEFINER trigger helper without an
-- explicit direct-execution revoke. The trigger remains installed and usable;
-- API roles and service_role must not call the helper as an RPC.
REVOKE ALL ON FUNCTION public.set_gift_redemption_order_country()
  FROM PUBLIC, anon, authenticated, service_role;

DO $verification$
BEGIN
  IF pg_catalog.has_function_privilege(
       'anon',
       'public.set_gift_redemption_order_country()',
       'EXECUTE'
     )
     OR pg_catalog.has_function_privilege(
       'authenticated',
       'public.set_gift_redemption_order_country()',
       'EXECUTE'
     )
     OR pg_catalog.has_function_privilege(
       'service_role',
       'public.set_gift_redemption_order_country()',
       'EXECUTE'
     )
  THEN
    RAISE EXCEPTION
      'Public default privilege hardening failed: redemption trigger helper is directly executable.';
  END IF;
END;
$verification$;

COMMENT ON FUNCTION public.set_gift_redemption_order_country() IS
  'SECURITY DEFINER trigger helper; direct execution is revoked from PUBLIC and API roles. Invoke only through its installed table trigger.';

COMMIT;
