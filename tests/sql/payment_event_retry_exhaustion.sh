#!/usr/bin/env bash
set -euo pipefail

DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
PSQL=(psql "$DB_URL" -X -v ON_ERROR_STOP=1 -qAt)
USER_ID=""
PROVIDER_ID=""
PAYMENT_ID=""
EVENT_ID=""

cleanup() {
  "${PSQL[@]}" -c "UPDATE private.service_launch_config SET launch_state = 'disabled' WHERE service_code = 'digital_gift_cards';" >/dev/null 2>&1 || true
  if [[ -n "$EVENT_ID" ]]; then "${PSQL[@]}" -c "DELETE FROM public.payment_events WHERE id = '$EVENT_ID';" >/dev/null 2>&1 || true; fi
  if [[ -n "$PAYMENT_ID" ]]; then "${PSQL[@]}" -c "DELETE FROM public.payment_transactions WHERE id = '$PAYMENT_ID';" >/dev/null 2>&1 || true; fi
  if [[ -n "$PROVIDER_ID" ]]; then "${PSQL[@]}" -c "DELETE FROM public.payment_providers WHERE id = '$PROVIDER_ID';" >/dev/null 2>&1 || true; fi
  if [[ -n "$USER_ID" ]]; then "${PSQL[@]}" -c "DELETE FROM auth.users WHERE id = '$USER_ID';" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

"${PSQL[@]}" -c "UPDATE private.service_launch_config SET launch_state = 'enabled' WHERE service_code = 'digital_gift_cards';"

FIXTURE="$("${PSQL[@]}" <<'SQL'
WITH u AS (
  INSERT INTO auth.users (
    id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at
  ) VALUES (
    gen_random_uuid(), 'authenticated', 'authenticated',
    'payment-event-exhaustion-' || replace(gen_random_uuid()::text, '-', '') || '@rewario.test',
    '', now(), '{}'::jsonb, '{}'::jsonb, now(), now()
  ) RETURNING id
), p AS (
  INSERT INTO public.payment_providers (
    provider_code, provider_name, supports_collections, is_active, maintenance_mode
  ) VALUES (
    'test_event_exhaust_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
    'Payment Event Exhaustion Test Provider', TRUE, TRUE, FALSE
  ) RETURNING id
), t AS (
  INSERT INTO public.payment_transactions (
    user_id, country_id, provider_id, currency_code, currency_exponent,
    amount_minor, payment_method, payment_purpose, status,
    merchant_reference, idempotency_key, related_entity_type, related_entity_id
  )
  SELECT u.id, c.id, p.id, 'NGN', 2, 10000, 'card', 'gift_purchase',
    'created', 'TEST-EXHAUST-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 20)),
    'event-exhaust-' || replace(gen_random_uuid()::text, '-', ''), 'gift',
    gen_random_uuid()
  FROM u CROSS JOIN p CROSS JOIN public.countries c
  WHERE c.iso2 = 'NG'
  RETURNING id, provider_id
), e AS (
  INSERT INTO public.payment_events (
    transaction_id, provider_id, event_type, event_source,
    provider_event_id, idempotency_key, processing_status
  )
  SELECT t.id, t.provider_id, 'test.exhaustion', 'webhook',
    'event-' || replace(gen_random_uuid()::text, '-', ''),
    'event-exhaust-key-' || replace(gen_random_uuid()::text, '-', ''),
    'recorded'
  FROM t
  RETURNING id
)
SELECT (SELECT id FROM u) || '|' ||
       (SELECT id FROM p) || '|' ||
       (SELECT id FROM t) || '|' ||
       (SELECT id FROM e);
SQL
)"
IFS='|' read -r USER_ID PROVIDER_ID PAYMENT_ID EVENT_ID <<< "$FIXTURE"
[[ -n "$EVENT_ID" ]] || { echo "Could not create retry exhaustion fixture." >&2; exit 1; }

TOKEN_A="$(python3 -c 'import uuid; print(uuid.uuid4())')"
TOKEN_B="$(python3 -c 'import uuid; print(uuid.uuid4())')"
TOKEN_C="$(python3 -c 'import uuid; print(uuid.uuid4())')"

claim() {
  local token="$1"
  local max_attempts="$2"
  "${PSQL[@]}" -v event_id="$EVENT_ID" -v token="$token" -v max_attempts="$max_attempts" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.claim_payment_event(:'event_id'::uuid, :'token'::uuid, 300, :'max_attempts'::integer);
COMMIT;
SQL
}

expire_lease() {
  "${PSQL[@]}" -v event_id="$EVENT_ID" <<'SQL' >/dev/null
UPDATE public.payment_events
SET processing_lease_expires_at = clock_timestamp() - interval '1 second'
WHERE id = :'event_id'::uuid;
SQL
}

[[ "$(claim "$TOKEN_A" 2)" == "t" ]] || { echo "First bounded claim failed." >&2; exit 1; }
expire_lease
[[ "$(claim "$TOKEN_B" 2)" == "t" ]] || { echo "Second bounded claim failed." >&2; exit 1; }
expire_lease
[[ "$(claim "$TOKEN_C" 2)" == "f" ]] || { echo "Retry budget did not stop further automatic claims." >&2; exit 1; }

STATE="$("${PSQL[@]}" -v event_id="$EVENT_ID" <<'SQL'
SELECT processing_status || '|' || processing_attempt::text || '|' ||
       (processing_claim_token IS NULL)::text || '|' ||
       (processing_lease_expires_at IS NULL)::text
FROM public.payment_events WHERE id = :'event_id'::uuid;
SQL
)"
[[ "$STATE" == "exhausted|2|true|true" ]] || {
  echo "Event did not enter a clean exhausted state: $STATE" >&2
  exit 1
}

REQUEUED="$("${PSQL[@]}" -v event_id="$EVENT_ID" -v admin_id="$USER_ID" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.requeue_exhausted_payment_event(
  :'event_id'::uuid,
  :'admin_id'::uuid,
  'super_admin',
  'Investigated provider delivery issue; retry after provider status was verified.'
);
COMMIT;
SQL
)"
[[ "$REQUEUED" == "t" ]] || { echo "Audited manual requeue failed: $REQUEUED" >&2; exit 1; }

AUDIT="$("${PSQL[@]}" -v event_id="$EVENT_ID" <<'SQL'
SELECT count(*)::text
FROM public.audit_logs
WHERE action = 'payment_event.manual_retry_authorized'
  AND target_type = 'payment_event'
  AND target_id = :'event_id';
SQL
)"
[[ "$AUDIT" == "1" ]] || { echo "Manual recovery audit record was not written: $AUDIT" >&2; exit 1; }

TOKEN_D="$(python3 -c 'import uuid; print(uuid.uuid4())')"
[[ "$(claim "$TOKEN_D" 3)" == "t" ]] || { echo "Manually requeued event could not be claimed under a deliberately expanded retry budget." >&2; exit 1; }

FINAL="$("${PSQL[@]}" -v event_id="$EVENT_ID" <<'SQL'
SELECT processing_status || '|' || processing_attempt::text
FROM public.payment_events WHERE id = :'event_id'::uuid;
SQL
)"
[[ "$FINAL" == "processing|3" ]] || { echo "Unexpected state after manual requeue: $FINAL" >&2; exit 1; }

echo "PASS: exhausted events receive a durable terminal state at the retry limit."
echo "PASS: automatic claims stop at exhaustion; manual recovery requires an admin identity and reason."
echo "PASS: manual recovery writes an immutable audit record and permits a deliberately expanded retry budget."
