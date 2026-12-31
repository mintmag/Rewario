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
    'payment-event-lease-' || replace(gen_random_uuid()::text, '-', '') || '@rewario.test',
    '', now(), '{}'::jsonb, '{}'::jsonb, now(), now()
  ) RETURNING id
), p AS (
  INSERT INTO public.payment_providers (
    provider_code, provider_name, supports_collections, is_active, maintenance_mode
  ) VALUES (
    'test_event_lease_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
    'Payment Event Lease Test Provider', TRUE, TRUE, FALSE
  ) RETURNING id
), t AS (
  INSERT INTO public.payment_transactions (
    user_id, country_id, provider_id, currency_code, currency_exponent,
    amount_minor, payment_method, payment_purpose, status,
    merchant_reference, idempotency_key, related_entity_type, related_entity_id
  )
  SELECT u.id, c.id, p.id, 'NGN', 2, 10000, 'card', 'gift_purchase',
    'created', 'TEST-EVENT-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 20)),
    'event-lease-' || replace(gen_random_uuid()::text, '-', ''), 'gift',
    gen_random_uuid()
  FROM u CROSS JOIN p CROSS JOIN public.countries c
  WHERE c.iso2 = 'NG'
  RETURNING id, provider_id
), e AS (
  INSERT INTO public.payment_events (
    transaction_id, provider_id, event_type, event_source,
    provider_event_id, idempotency_key, processing_status
  )
  SELECT t.id, t.provider_id, 'test.lease', 'webhook',
    'event-' || replace(gen_random_uuid()::text, '-', ''),
    'event-lease-key-' || replace(gen_random_uuid()::text, '-', ''),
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
if [[ -z "$EVENT_ID" ]]; then
  echo "Could not create payment event lease fixture." >&2
  exit 1
fi

TOKEN_A="$(python3 -c 'import uuid; print(uuid.uuid4())')"
TOKEN_B="$(python3 -c 'import uuid; print(uuid.uuid4())')"
TOKEN_C="$(python3 -c 'import uuid; print(uuid.uuid4())')"

CLAIM_A="$("${PSQL[@]}" -v event_id="$EVENT_ID" -v token="$TOKEN_A" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.claim_payment_event(:'event_id'::uuid, :'token'::uuid, 300, 3);
COMMIT;
SQL
)"
[[ "$CLAIM_A" == "t" ]] || { echo "Initial event claim failed: $CLAIM_A" >&2; exit 1; }

CLAIM_B_ACTIVE="$("${PSQL[@]}" -v event_id="$EVENT_ID" -v token="$TOKEN_B" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.claim_payment_event(:'event_id'::uuid, :'token'::uuid, 300, 3);
COMMIT;
SQL
)"
[[ "$CLAIM_B_ACTIVE" == "f" ]] || { echo "A second worker claimed an active lease." >&2; exit 1; }

"${PSQL[@]}" -v event_id="${EVENT_ID}" <<'SQL' >/dev/null
UPDATE public.payment_events
SET processing_lease_expires_at = clock_timestamp() - interval '1 second'
WHERE id = :'event_id'::uuid;
SQL

CLAIM_B_EXPIRED="$("${PSQL[@]}" -v event_id="$EVENT_ID" -v token="$TOKEN_B" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.claim_payment_event(:'event_id'::uuid, :'token'::uuid, 300, 3);
COMMIT;
SQL
)"
[[ "$CLAIM_B_EXPIRED" == "t" ]] || { echo "Expired lease was not reclaimed: $CLAIM_B_EXPIRED" >&2; exit 1; }

STALE_COMPLETE="$("${PSQL[@]}" -v event_id="$EVENT_ID" -v token="$TOKEN_A" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.complete_payment_event(:'event_id'::uuid, :'token'::uuid);
COMMIT;
SQL
)"
STALE_FAIL="$("${PSQL[@]}" -v event_id="$EVENT_ID" -v token="$TOKEN_A" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.fail_payment_event(:'event_id'::uuid, :'token'::uuid);
COMMIT;
SQL
)"
[[ "$STALE_COMPLETE" == "f" && "$STALE_FAIL" == "f" ]] || {
  echo "A stale worker was able to mutate a reclaimed event." >&2
  exit 1
}

CURRENT_COMPLETE="$("${PSQL[@]}" -v event_id="$EVENT_ID" -v token="$TOKEN_B" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.complete_payment_event(:'event_id'::uuid, :'token'::uuid);
COMMIT;
SQL
)"
[[ "$CURRENT_COMPLETE" == "t" ]] || { echo "Current owner could not complete the event." >&2; exit 1; }

FINAL="$("${PSQL[@]}" -v event_id="$EVENT_ID" <<'SQL'
SELECT processing_status || '|' ||
       processing_attempt::text || '|' ||
       (processed_at IS NOT NULL)::text || '|' ||
       (last_attempt_finished_at IS NOT NULL)::text ||
       '|' || (processing_claim_token IS NULL)::text
FROM public.payment_events WHERE id = :'event_id'::uuid;
SQL
)"
[[ "$FINAL" == "processed|2|true|true|true" ]] || {
  echo "Unexpected terminal event state: $FINAL" >&2
  exit 1
}

TERMINAL_REPLAY="$("${PSQL[@]}" -v event_id="$EVENT_ID" -v token="$TOKEN_C" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.claim_payment_event(:'event_id'::uuid, :'token'::uuid, 300, 3);
COMMIT;
SQL
)"
[[ "$TERMINAL_REPLAY" == "f" ]] || { echo "Terminal event was claimable again." >&2; exit 1; }

echo "PASS: active leases reject a second worker and expired leases can be reclaimed."
echo "PASS: stale claim tokens cannot complete or fail a reclaimed event."
echo "PASS: current claim completes once; terminal events cannot be reclaimed."
