# Stage 9.5.192 — Scheduled support SLA monitoring

## What this stage adds

- A system-only atomic RPC that records first-response and resolution breaches.
- A durable run ledger keyed by a scheduler-generated UUID. Replaying a run UUID returns the prior result without duplicate case events or audit records.
- A transaction advisory lock so overlapping scheduled invocations do not race.
- A 500-ticket maximum per run, matching the manual sweep's bounded workload.
- A server-to-server Edge Function receiver that verifies HMAC-SHA256 over the exact request body and a timestamp.
- System-attributed audit and administrative activity records; no human Super Admin account is impersonated.

The existing manual Super Admin action remains available.

## Intentionally not activated

The migration does not install extensions, create a cron job, or schedule a live request. The hosted project remains unchanged until the complete migration set is deliberately applied. The scheduler receiver also rejects requests until `SUPPORT_SLA_SCHEDULER_SECRET` is configured as an Edge Function secret.

## Activation checklist (later, after approval)

1. Confirm the hosted Postgres version and enable the supported `pg_cron`, `pg_net`, and Vault extensions from Supabase Dashboard.
2. Generate a high-entropy random scheduler secret (at least 32 bytes). Store it as the Edge Function secret `SUPPORT_SLA_SCHEDULER_SECRET`; do not put it in GitHub, SQL source, browser code, or logs.
3. Store the same secret in Supabase Vault under the name `support_sla_scheduler_secret`. Store the project URL in Vault under `project_url`.
4. Deploy the `support-sla-scheduler` Edge Function with JWT verification disabled as declared in `supabase/config.toml`. Its own timestamped HMAC check is mandatory.
5. Create the cron job only after the secret and function are present. Use a five-minute schedule initially. The request body must contain a fresh UUID for `run_id`; use the exact raw JSON string for HMAC signing.
6. Monitor `cron.job_run_details`, the function logs, `support_sla_monitor_runs`, and support-ticket events. Keep the manual Super Admin sweep available as a fallback.
7. Rotate the secret on a controlled schedule. If the project is cloned/restored, rotate the secret on both sides before enabling jobs so a copied database cannot call the original project's endpoint.

## Vault-backed cron request pattern

The database job should generate a timestamp and JSON body, compute:

`HMAC-SHA256(secret, timestamp || '.' || raw_body)`

and send the timestamp and lowercase hex signature in `x-rewario-timestamp` and `x-rewario-signature`. The secret itself must never be sent in a request header. Supabase documents that pg_net queues request headers until delivery; a signature avoids placing the secret in that queue.

Do not copy a sample secret into SQL history. Configure Vault and the Edge Function secret through the appropriate secured dashboard flows. The exact cron SQL should be generated and reviewed at activation time against the project's installed extension versions.

## SLA semantics

Deadlines still use calendar minutes. Business-hours calendars, holidays, pause/resume accounting, automatic escalation, and customer/staff breach notifications are not part of this stage. A run detects breaches; it does not automatically change ticket priority or status.
