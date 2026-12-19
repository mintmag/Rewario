#!/usr/bin/env bash
set -euo pipefail

# Real two-connection test for the gift-row serialization boundary.
# Runs only against the disposable Supabase database started by CI.

DB_URL="${DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
PSQL=(psql "$DB_URL" -X -v ON_ERROR_STOP=1 -qAt)

tmp_dir="$(mktemp -d)"
cleanup() {
  if [[ -n "${GIFT_ID:-}" ]]; then
    "${PSQL[@]}" -c "UPDATE public.digital_gifts SET payment_transaction_id = NULL WHERE id = '$GIFT_ID';" >/dev/null 2>&1 || true
    "${PSQL[@]}" -c "DELETE FROM public.payment_transactions WHERE related_entity_type = 'gift' AND related_entity_id = '$GIFT_ID';" >/dev/null 2>&1 || true
    "${PSQL[@]}" -c "DELETE FROM public.digital_gifts WHERE id = '$GIFT_ID';" >/dev/null 2>&1 || true
  fi
  if [[ -n "${CONFIG_ID:-}" ]]; then
    "${PSQL[@]}" -c "DELETE FROM public.payment_provider_configs WHERE id = '$CONFIG_ID';" >/dev/null 2>&1 || true
  fi
  if [[ -n "${PROVIDER_ID:-}" ]]; then
    "${PSQL[@]}" -c "DELETE FROM public.payment_providers WHERE id = '$PROVIDER_ID';" >/dev/null 2>&1 || true
  fi
  if [[ -n "${USER_ID:-}" ]]; then
    "${PSQL[@]}" -c "DELETE FROM auth.users WHERE id = '$USER_ID';" >/dev/null 2>&1 || true
  fi
  rm -rf "$tmp_dir"
}
trap cleanup EXIT

# Create isolated fixture rows using the seeded Nigeria country/currency.
FIXTURE="$("${PSQL[@]}" <<'SQL'
WITH new_user AS (
  INSERT INTO auth.users (
    id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at
  )
  VALUES (
    gen_random_uuid(), 'authenticated', 'authenticated',
    'atomic-reservation-' || replace(gen_random_uuid()::text, '-', '') || '@rewario.test',
    '', now(), '{}'::jsonb, '{}'::jsonb, now(), now()
  )
  RETURNING id
), new_provider AS (
  INSERT INTO public.payment_providers (
    provider_code, provider_name, supports_collections, is_active,
    maintenance_mode
  )
  VALUES (
    'test_atomic_reservation_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
    'Atomic Reservation Test Provider',
    TRUE, TRUE, FALSE
  )
  RETURNING id
), new_config AS (
  INSERT INTO public.payment_provider_configs (
    country_id, provider_id, currency_code, payment_method,
    priority, is_primary, is_enabled, maintenance_mode
  )
  SELECT c.id, p.id, 'NGN', 'card', 1, FALSE, TRUE, FALSE
  FROM public.countries c CROSS JOIN new_provider p
  WHERE c.iso2 = 'NG'
  RETURNING id, country_id
), new_gift AS (
  INSERT INTO public.digital_gifts (
    sender_user_id, country_id, currency_code, currency_exponent,
    gift_reference, original_value_minor, remaining_value_minor,
    reveal_pin_hash, redemption_secret_hash, sender_message, status
  )
  SELECT u.id, cfg.country_id, 'NGN', 2,
    'TEST-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 20)),
    125000, 0, repeat('a', 64), repeat('b', 64),
    'Concurrency reservation integration test', 'draft'
  FROM new_user u CROSS JOIN new_config cfg
  RETURNING id, sender_user_id
)
SELECT
  (SELECT id FROM new_user) || '|' ||
  (SELECT id FROM new_gift) || '|' ||
  (SELECT id FROM new_config) || '|' ||
  (SELECT id FROM new_provider);
SQL
)"

IFS='|' read -r USER_ID GIFT_ID CONFIG_ID PROVIDER_ID <<< "$FIXTURE"
if [[ -z "$USER_ID" || -z "$GIFT_ID" || -z "$CONFIG_ID" || -z "$PROVIDER_ID" ]]; then
  echo "Fixture setup failed; expected user, gift and provider-config IDs." >&2
  exit 1
fi

# Session A reserves the payment, then deliberately holds its transaction
# open. Session B starts while A owns the gift row lock and must wait.
(
  "${PSQL[@]}" -v user_id="$USER_ID" -v gift_id="$GIFT_ID" -v config_id="$CONFIG_ID" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT (public.reserve_digital_gift_payment(
  :'user_id'::uuid, :'gift_id'::uuid, :'config_id'::uuid,
  'card', 'concurrency-session-a-key-0001', 'atomic-test@rewario.test'
)).id;
SELECT 'SESSION_A_LOCKED';
SELECT pg_sleep(2);
COMMIT;
SQL
) >"$tmp_dir/session-a.out" 2>"$tmp_dir/session-a.err" &
SESSION_A_PID=$!

# Do not launch B until A has returned from the reservation RPC while still
# holding its uncommitted transaction (and therefore the gift row lock).
for attempt in $(seq 1 100); do
  if grep -q '^SESSION_A_LOCKED

(
  "${PSQL[@]}" -v user_id="$USER_ID" -v gift_id="$GIFT_ID" -v config_id="$CONFIG_ID" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT (public.reserve_digital_gift_payment(
  :'user_id'::uuid, :'gift_id'::uuid, :'config_id'::uuid,
  'card', 'concurrency-session-b-key-0002', 'atomic-test@rewario.test'
)).id;
COMMIT;
SQL
) >"$tmp_dir/session-b.out" 2>"$tmp_dir/session-b.err" &
SESSION_B_PID=$!

wait "$SESSION_A_PID" || {
  cat "$tmp_dir/session-a.err" >&2
  exit 1
}
wait "$SESSION_B_PID" || {
  cat "$tmp_dir/session-b.err" >&2
  exit 1
}

PAYMENT_A="$(grep -E '^[0-9a-f]{8}-[0-9a-f-]{27,}$' "$tmp_dir/session-a.out" | tail -n 1 || true)"
PAYMENT_B="$(grep -E '^[0-9a-f]{8}-[0-9a-f-]{27,}$' "$tmp_dir/session-b.out" | tail -n 1 || true)"

if [[ -z "$PAYMENT_A" || -z "$PAYMENT_B" ]]; then
  echo "Could not read both reservation results." >&2
  echo "Session A:" >&2; cat "$tmp_dir/session-a.out" "$tmp_dir/session-a.err" >&2
  echo "Session B:" >&2; cat "$tmp_dir/session-b.out" "$tmp_dir/session-b.err" >&2
  exit 1
fi

if [[ "$PAYMENT_A" != "$PAYMENT_B" ]]; then
  echo "Concurrency failure: sessions returned different payment IDs." >&2
  echo "A=$PAYMENT_A B=$PAYMENT_B" >&2
  exit 1
fi
PAYMENT_ID="$PAYMENT_A"

COUNTS="$("${PSQL[@]}" -v gift_id="$GIFT_ID" -v payment_id="$PAYMENT_ID" <<'SQL'
SELECT
  (SELECT count(*) FROM public.payment_transactions
   WHERE related_entity_type = 'gift' AND related_entity_id = :'gift_id'::uuid
     AND payment_purpose = 'gift_purchase'
     AND status IN ('created','pending','processing'))
  || '|' ||
  (SELECT count(*) FROM public.digital_gifts
   WHERE id = :'gift_id'::uuid
     AND payment_transaction_id = :'payment_id'::uuid
     AND status = 'payment_pending');
SQL
)"
IFS='|' read -r PAYMENT_COUNT LINK_COUNT <<< "$COUNTS"

if [[ "$PAYMENT_COUNT" != "1" || "$LINK_COUNT" != "1" ]]; then
  echo "Concurrency invariant failed: payment_count=$PAYMENT_COUNT gift_link_count=$LINK_COUNT" >&2
  exit 1
fi

echo "PASS: two concurrent sessions with different idempotency keys returned the same payment ID."
echo "PASS: exactly one active gift payment exists and the gift links to that payment."
 "$tmp_dir/session-a.out"; then
    break
  fi
  if ! kill -0 "$SESSION_A_PID" 2>/dev/null; then
    cat "$tmp_dir/session-a.err" >&2
    echo "Session A exited before establishing the lock." >&2
    exit 1
  fi
  sleep 0.1
done
if ! grep -q '^SESSION_A_LOCKED

(
  "${PSQL[@]}" -v user_id="$USER_ID" -v gift_id="$GIFT_ID" -v config_id="$CONFIG_ID" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT (public.reserve_digital_gift_payment(
  :'user_id'::uuid, :'gift_id'::uuid, :'config_id'::uuid,
  'card', 'concurrency-session-b-key-0002', 'atomic-test@rewario.test'
)).id;
COMMIT;
SQL
) >"$tmp_dir/session-b.out" 2>"$tmp_dir/session-b.err" &
SESSION_B_PID=$!

wait "$SESSION_A_PID" || {
  cat "$tmp_dir/session-a.err" >&2
  exit 1
}
wait "$SESSION_B_PID" || {
  cat "$tmp_dir/session-b.err" >&2
  exit 1
}

PAYMENT_A="$(grep -E '^[0-9a-f]{8}-[0-9a-f-]{27,}$' "$tmp_dir/session-a.out" | tail -n 1 || true)"
PAYMENT_B="$(grep -E '^[0-9a-f]{8}-[0-9a-f-]{27,}$' "$tmp_dir/session-b.out" | tail -n 1 || true)"

if [[ -z "$PAYMENT_A" || -z "$PAYMENT_B" ]]; then
  echo "Could not read both reservation results." >&2
  echo "Session A:" >&2; cat "$tmp_dir/session-a.out" "$tmp_dir/session-a.err" >&2
  echo "Session B:" >&2; cat "$tmp_dir/session-b.out" "$tmp_dir/session-b.err" >&2
  exit 1
fi

if [[ "$PAYMENT_A" != "$PAYMENT_B" ]]; then
  echo "Concurrency failure: sessions returned different payment IDs." >&2
  echo "A=$PAYMENT_A B=$PAYMENT_B" >&2
  exit 1
fi
PAYMENT_ID="$PAYMENT_A"

COUNTS="$("${PSQL[@]}" -v gift_id="$GIFT_ID" -v payment_id="$PAYMENT_ID" <<'SQL'
SELECT
  (SELECT count(*) FROM public.payment_transactions
   WHERE related_entity_type = 'gift' AND related_entity_id = :'gift_id'::uuid
     AND payment_purpose = 'gift_purchase'
     AND status IN ('created','pending','processing'))
  || '|' ||
  (SELECT count(*) FROM public.digital_gifts
   WHERE id = :'gift_id'::uuid
     AND payment_transaction_id = :'payment_id'::uuid
     AND status = 'payment_pending');
SQL
)"
IFS='|' read -r PAYMENT_COUNT LINK_COUNT <<< "$COUNTS"

if [[ "$PAYMENT_COUNT" != "1" || "$LINK_COUNT" != "1" ]]; then
  echo "Concurrency invariant failed: payment_count=$PAYMENT_COUNT gift_link_count=$LINK_COUNT" >&2
  exit 1
fi

echo "PASS: two concurrent sessions with different idempotency keys returned the same payment ID."
echo "PASS: exactly one active gift payment exists and the gift links to that payment."
 "$tmp_dir/session-a.out"; then
  echo "Timed out waiting for session A to establish its reservation lock." >&2
  exit 1
fi

(
  "${PSQL[@]}" -v user_id="$USER_ID" -v gift_id="$GIFT_ID" -v config_id="$CONFIG_ID" <<'SQL'
BEGIN;
SET LOCAL ROLE service_role;
SELECT (public.reserve_digital_gift_payment(
  :'user_id'::uuid, :'gift_id'::uuid, :'config_id'::uuid,
  'card', 'concurrency-session-b-key-0002', 'atomic-test@rewario.test'
)).id;
COMMIT;
SQL
) >"$tmp_dir/session-b.out" 2>"$tmp_dir/session-b.err" &
SESSION_B_PID=$!

wait "$SESSION_A_PID" || {
  cat "$tmp_dir/session-a.err" >&2
  exit 1
}
wait "$SESSION_B_PID" || {
  cat "$tmp_dir/session-b.err" >&2
  exit 1
}

PAYMENT_A="$(grep -E '^[0-9a-f]{8}-[0-9a-f-]{27,}$' "$tmp_dir/session-a.out" | tail -n 1 || true)"
PAYMENT_B="$(grep -E '^[0-9a-f]{8}-[0-9a-f-]{27,}$' "$tmp_dir/session-b.out" | tail -n 1 || true)"

if [[ -z "$PAYMENT_A" || -z "$PAYMENT_B" ]]; then
  echo "Could not read both reservation results." >&2
  echo "Session A:" >&2; cat "$tmp_dir/session-a.out" "$tmp_dir/session-a.err" >&2
  echo "Session B:" >&2; cat "$tmp_dir/session-b.out" "$tmp_dir/session-b.err" >&2
  exit 1
fi

if [[ "$PAYMENT_A" != "$PAYMENT_B" ]]; then
  echo "Concurrency failure: sessions returned different payment IDs." >&2
  echo "A=$PAYMENT_A B=$PAYMENT_B" >&2
  exit 1
fi
PAYMENT_ID="$PAYMENT_A"

COUNTS="$("${PSQL[@]}" -v gift_id="$GIFT_ID" -v payment_id="$PAYMENT_ID" <<'SQL'
SELECT
  (SELECT count(*) FROM public.payment_transactions
   WHERE related_entity_type = 'gift' AND related_entity_id = :'gift_id'::uuid
     AND payment_purpose = 'gift_purchase'
     AND status IN ('created','pending','processing'))
  || '|' ||
  (SELECT count(*) FROM public.digital_gifts
   WHERE id = :'gift_id'::uuid
     AND payment_transaction_id = :'payment_id'::uuid
     AND status = 'payment_pending');
SQL
)"
IFS='|' read -r PAYMENT_COUNT LINK_COUNT <<< "$COUNTS"

if [[ "$PAYMENT_COUNT" != "1" || "$LINK_COUNT" != "1" ]]; then
  echo "Concurrency invariant failed: payment_count=$PAYMENT_COUNT gift_link_count=$LINK_COUNT" >&2
  exit 1
fi

echo "PASS: two concurrent sessions with different idempotency keys returned the same payment ID."
echo "PASS: exactly one active gift payment exists and the gift links to that payment."
