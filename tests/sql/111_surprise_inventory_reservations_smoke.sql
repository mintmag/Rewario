-- Migration 111: atomic Rewario Surprises product inventory reservations.
DO $$
DECLARE
  v_name TEXT;
  v_count INTEGER;
BEGIN
  IF to_regclass('private.surprise_inventory_reservations') IS NULL THEN
    RAISE EXCEPTION 'Private Surprise inventory reservation table is missing';
  END IF;

  IF has_table_privilege('anon','private.surprise_inventory_reservations','SELECT')
     OR has_table_privilege('authenticated','private.surprise_inventory_reservations','SELECT')
     OR has_table_privilege('service_role','private.surprise_inventory_reservations','SELECT')
     OR has_table_privilege('service_role','private.surprise_inventory_reservations','INSERT')
     OR has_table_privilege('service_role','private.surprise_inventory_reservations','UPDATE')
     OR has_table_privilege('service_role','private.surprise_inventory_reservations','DELETE') THEN
    RAISE EXCEPTION 'Private inventory reservations must not grant direct table access to API roles';
  END IF;

  FOREACH v_name IN ARRAY ARRAY[
    'public.reserve_surprise_product_items(uuid,uuid,jsonb,integer)',
    'public.get_surprise_offer_reservable_stock(uuid[])',
    'public.consume_surprise_inventory_reservations(uuid)',
    'public.expire_surprise_inventory_reservations(integer)',
    'public.release_surprise_inventory_reservations(uuid,text)'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1
        FROM pg_catalog.pg_proc AS p
       WHERE p.oid = v_name::regprocedure
         AND p.prosecdef = TRUE
         AND pg_catalog.array_to_string(p.proconfig, ',') LIKE '%search_path=""%'
    ) THEN
      RAISE EXCEPTION 'Surprise inventory RPC % is missing SECURITY DEFINER or pinned search_path', v_name;
    END IF;

    IF pg_catalog.has_function_privilege('anon', v_name, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_name, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', v_name, 'EXECUTE') THEN
      RAISE EXCEPTION 'Surprise inventory RPC % has unsafe execution grants', v_name;
    END IF;
  END LOOP;

  SELECT pg_catalog.count(*)
    INTO v_count
    FROM pg_catalog.pg_constraint
   WHERE conrelid = 'private.surprise_inventory_reservations'::regclass
     AND conname IN (
       'surprise_inventory_reservation_item_order_fk',
       'surprise_inventory_reservation_order_offer_unique',
       'surprise_inventory_reservation_item_unique'
     );

  IF v_count <> 3 THEN
    RAISE EXCEPTION 'Surprise inventory reservation integrity constraints are incomplete';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_indexes
     WHERE schemaname = 'private'
       AND indexname = 'surprise_inventory_reservations_offer_active_idx'
  ) THEN
    RAISE EXCEPTION 'Active inventory reservation lookup index is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM information_schema.triggers
     WHERE trigger_schema = 'public'
       AND event_object_table = 'surprise_order_items'
       AND trigger_name = 'surprise_order_item_snapshot_immutable'
  ) THEN
    RAISE EXCEPTION 'Surprise product and supplier snapshots must be immutable';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM information_schema.triggers
     WHERE trigger_schema = 'private'
       AND event_object_table = 'surprise_inventory_reservations'
       AND trigger_name = 'surprise_inventory_reservation_transition_guard'
  ) THEN
    RAISE EXCEPTION 'Inventory reservation lifecycle guard is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'private.surprise_inventory_reservations'::regclass
       AND conname = 'surprise_inventory_reservation_terminal_state_valid'
  ) THEN
    RAISE EXCEPTION 'Inventory reservation terminal-state constraint is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM information_schema.triggers
     WHERE trigger_schema = 'public'
       AND event_object_table = 'surprise_order_items'
       AND trigger_name = 'surprise_order_item_assign_fulfilment_identity'
  ) THEN
    RAISE EXCEPTION 'Surprise product line-item fulfilment identity trigger is missing';
  END IF;
END;
$$;
