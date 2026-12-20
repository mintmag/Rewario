#!/usr/bin/env bash
set -euo pipefail

DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
PSQL=(psql "$DB_URL" -X -v ON_ERROR_STOP=1 -qAt)
USER_ID=""
PAYMENT_ID=""

cleanup() {
  "${PSQL[@]}" -c "UPDATE private.service_launch_config SET launch_state = 'disabled' WHERE service_code = 'digital_gift_cards';" >/dev/null 2>&1 || true
  if [[ -n "$PAYMENT_ID" ]]; then "${PSQL[@]}" -c "DELETE FROM private.payment_checkout_initializations WHERE payment_id = '$PAYMENT_ID'; DELETE FROM public.payment_transactions WHERE id = '$PAYMENT_ID';" >/dev/null 2>&1 || true; fi
  if [[ -n "$USER_ID" ]]; then "${PSQL[@]}" -c "DELETE FROM public.credit_ledger_entries WHERE user_id = '$USER_ID'; DELETE FROM public.credit_accounts WHERE user_id = '$USER_ID'; DELETE FROM auth.users WHERE id = '$USER_ID';" >/dev/null 2>&1 || true; fi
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
    'checkout-init-' || replace(gen_random_uuid()::text, '-', '') || '@rewario.test',
    '', now(), '{}'::jsonb, '{}'::jsonb, now(), now()
  ) RETURNING id
), p AS (
  INSERT INTO public.payment_providers (
    provider_code, provider_name, supports_collections, is_active, maintenance_mode
  ) VALUES (
    'paystack', 'Paystack Checkout Initialization Test', TRUE, TRUE, FALSE
  )
  ON CONFLICT (provider_code) DO NOTHING
  RETURNING id
), provider AS (
  SELECT id FROM p
  UNION ALL
  SELECT id FROM public.payment_providers WHERE provider_code = 'paystack'
  LIMIT 1
), t AS (
  INSERT INTO public.payment_transactions (
    user_id, country_id, provider_id, currency_code, currency_exponent,
    amount_minor, payment_method, payment_purpose, status,
    merchant_reference, provider_reference, idempotency_key,
    related_entity_type, related_entity_id
  )
  SELECT u.id, c.id, p.id, 'NGN', 2, 15000, 'card', 'gift_purchase',
    'created', 'RWG-TEST-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)),
    NULL, 'checkout-init-' || replace(gen_random_uuid()::text, '-', ''),
    'gift', gen_random_uuid()
  FROM u CROSS JOIN provider p CROSS JOIN public.countries c
  WHERE c.iso2 = 'NG'
  RETURNING id, user_id, provider_id
)
SELECT (SELECT id FROM u) || '|' || (SELECT id FROM provider) || '|' || (SELECT id FROM t);
SQL
)"
IFS='|' read -r USER_ID PROVIDER_ID PAYMENT_ID <<< "$FIXTURE"
[[ -n "$PAYMENT_ID" ]] || { echo "Could not create checkout initialization fixture." >&2; exit 1; }

TOKEN_A="$(python3 -c 'import uuid; print(uuid.uuid4())')"
TOKEN_B="$(python3 -c 'import uuid; print(uuid.uuid4())')"
TOKEN_C="$(python3 -c 'import uuid; print(uuid.uuid4())')"
CHECKOUT_URL="https://checkout.paystack.com/test-session-123"

claim() {
  local token="$1"
  "${PSQL[@]}" -v payment_id="$PAYMENT_ID" -v token="$token" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT initialization_status || '|' || COALESCE(claim_token::text, '') || '|' ||
       COALESCE(checkout_url, '') || '|' || attempt_count::text
FROM public.claim_payment_checkout_initialization(:'payment_id'::uuid, :'token'::uuid, 90);
COMMIT;
SQL
}

FIRST_FILE="$(mktemp)"
SECOND_FILE="$(mktemp)"
claim "$TOKEN_A" >"$FIRST_FILE" &
PID_A=$!
claim "$TOKEN_B" >"$SECOND_FILE" &
PID_B=$!
wait "$PID_A"
wait "$PID_B"
FIRST="$(cat "$FIRST_FILE")"
SECOND="$(cat "$SECOND_FILE")"
rm -f "$FIRST_FILE" "$SECOND_FILE"

if [[ "$FIRST" == "initializing|$TOKEN_A||1" && "$SECOND" == "initializing|||1" ]]; then
  STALE_TOKEN="$TOKEN_B"
elif [[ "$SECOND" == "initializing|$TOKEN_B||1" && "$FIRST" == "initializing|||1" ]]; then
  STALE_TOKEN="$TOKEN_A"
else
  echo "Concurrent requests did not produce exactly one initialization claim: A=$FIRST B=$SECOND" >&2
  exit 1
fi

# Simulate a worker crash after the provider may or may not have accepted the
# request. Lease expiry must become unknown and cannot be reclaimed.
"${PSQL[@]}" -v payment_id="$PAYMENT_ID" <<'SQL' >/dev/null
UPDATE private.payment_checkout_initializations
SET lease_expires_at = clock_timestamp() - interval '1 second'
WHERE payment_id = :'payment_id'::uuid;
SQL
EXPIRED="$(claim "$TOKEN_C")"
[[ "$EXPIRED" == "unknown|||1" ]] || { echo "Expired initialization was not fenced as unknown: $EXPIRED" >&2; exit 1; }

STALE_COMPLETE="$("${PSQL[@]}" -v payment_id="$PAYMENT_ID" -v token="$STALE_TOKEN" -v url="$CHECKOUT_URL" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.complete_payment_checkout_initialization(:'payment_id'::uuid, :'token'::uuid, :'url');
COMMIT;
SQL
)"
[[ "$STALE_COMPLETE" == "f" ]] || { echo "Stale worker persisted a checkout URL." >&2; exit 1; }

# A second fixture attempt is deliberately not created. Prove that unknown
# remains terminal for automatic claims, even with a new token.
UNKNOWN_RETRY="$(claim "$(python3 -c 'import uuid; print(uuid.uuid4())')")"
[[ "$UNKNOWN_RETRY" == "unknown|||1" ]] || { echo "Unknown checkout was automatically reinitialized: $UNKNOWN_RETRY" >&2; exit 1; }

# Simulate provider acceptance + URL returned + DB commit, with the caller
# losing the completion response. A later request must replay the same URL.
READY_PAYMENT="$("${PSQL[@]}" <<'SQL'
WITH u AS (
  INSERT INTO auth.users (
    id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at
  ) VALUES (
    gen_random_uuid(), 'authenticated', 'authenticated',
    'checkout-ready-' || replace(gen_random_uuid()::text, '-', '') || '@rewario.test',
    '', now(), '{}'::jsonb, '{}'::jsonb, now(), now()
  ) RETURNING id
)
SELECT id FROM u;
SQL
)"
READY_ID="$("${PSQL[@]}" -v user_id="$READY_PAYMENT" <<'SQL'
INSERT INTO public.payment_transactions (
  user_id, country_id, provider_id, currency_code, currency_exponent,
  amount_minor, payment_method, payment_purpose, status,
  merchant_reference, provider_reference, idempotency_key,
  related_entity_type, related_entity_id
)
SELECT :'user_id'::uuid, c.id, p.id, 'NGN', 2, 25000, 'card', 'gift_purchase',
  'created', 'RWG-READY-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)),
  NULL, 'checkout-ready-' || replace(gen_random_uuid()::text, '-', ''),
  'gift', gen_random_uuid()
FROM public.countries c
JOIN public.payment_providers p ON p.provider_code = 'paystack'
WHERE c.iso2 = 'NG'
RETURNING id;
SQL
)"
READY_TOKEN="$(python3 -c 'import uuid; print(uuid.uuid4())')"
READY_CLAIM="$("${PSQL[@]}" -v payment_id="$READY_ID" -v token="$READY_TOKEN" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT initialization_status || '|' || COALESCE(claim_token::text, '')
FROM public.claim_payment_checkout_initialization(:'payment_id'::uuid, :'token'::uuid, 90);
COMMIT;
SQL
)"
[[ "$READY_CLAIM" == "initializing|$READY_TOKEN" ]] || { echo "Ready fixture claim failed: $READY_CLAIM" >&2; exit 1; }
COMPLETED="$("${PSQL[@]}" -v payment_id="$READY_ID" -v token="$READY_TOKEN" -v url="$CHECKOUT_URL" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.complete_payment_checkout_initialization(:'payment_id'::uuid, :'token'::uuid, :'url');
COMMIT;
SQL
)"
[[ "$COMPLETED" == "t" ]] || { echo "Current owner could not persist checkout URL." >&2; exit 1; }
READY_REPLAY="$("${PSQL[@]}" -v payment_id="$READY_ID" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT initialization_status || '|' || checkout_url
FROM public.claim_payment_checkout_initialization(:'payment_id'::uuid, gen_random_uuid(), 90);
COMMIT;
SQL
)"
[[ "$READY_REPLAY" == "ready|$CHECKOUT_URL" ]] || { echo "Ready checkout did not replay the exact stored URL: $READY_REPLAY" >&2; exit 1; }

"${PSQL[@]}" -c "DELETE FROM private.payment_checkout_initializations WHERE payment_id = '$READY_ID'; DELETE FROM public.payment_transactions WHERE id = '$READY_ID'; DELETE FROM public.credit_ledger_entries WHERE user_id = '$READY_PAYMENT'; DELETE FROM public.credit_accounts WHERE user_id = '$READY_PAYMENT'; DELETE FROM auth.users WHERE id = '$READY_PAYMENT';" >/dev/null

echo "PASS: only one worker can claim provider checkout initialization."
echo "PASS: expired leases become unknown; stale workers cannot persist URLs; unknown never reinitializes."
echo "PASS: a committed ready URL is replayed exactly after a simulated lost response."
