# Stage 9.5.151 — Expired media cleanup retry safety

## Scope

This stage hardens the existing bounded cleanup worker for incomplete private-media uploads. It does not expand media acceptance to physical Surprises or corporate gifts.

## Retry behavior

- The worker continues to select only expired assets in the `upload_pending` state.
- Active attachments and unexpected bucket/path values remain fail-closed and are skipped.
- Storage removal occurs before database finalisation. Repeating removal for an already-absent object is treated as an idempotent cleanup attempt by the Storage API.
- The upload session is marked expired before the media asset is marked deleted.
- If session finalisation fails, the asset remains pending and can be retried.
- If asset finalisation fails after session expiry, the asset remains pending and can be retried; the session update is safely a no-op on later attempts.
- The worker counts an item as deleted only after the media-asset state update succeeds.

## Release boundary

The worker remains unscheduled and undeployed. No live media was removed. A scheduler, secret provisioning, monitoring/alerting and operational retention review remain prerequisites before activation.

## Service coverage

The current sender upload and recipient playback endpoints remain Digital Gift-specific. Physical Surprise and corporate media must receive separate context-specific ownership and recipient-access checks before those flows accept recordings. No public availability claim is made.
