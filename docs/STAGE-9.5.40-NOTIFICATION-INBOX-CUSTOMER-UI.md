# Stage 9.5.40 — Customer Notification Inbox UI

## Delivered
- Adds a reusable customer inbox module in `js/notifications.js`.
- Obtains a current access token from the authenticated Supabase browser session for every API request.
- Calls only the authenticated `notification-inbox` Edge Function; no service-role key or database credential is present in browser code.
- Supports unread and archived filters, pagination, refresh, mark-read/unread, archive/restore and mark-all-read.
- Inserts API content with DOM text nodes / `textContent`, never API-supplied HTML.
- Restricts action links to same-origin URLs or HTTPS destinations; rejects protocol-relative and credential-bearing URLs.
- Adds responsive, keyboard-focus-visible styles in `css/notifications.css`.

## Integration
The customer shell can mount the module after its authenticated Supabase client is initialized:

```html
<link rel="stylesheet" href="/css/notifications.css">
<div id="notification-inbox"></div>
<script type="module">
  import { mountNotificationInbox } from "/js/notifications.js";
  mountNotificationInbox({
    root: document.querySelector("#notification-inbox"),
    supabase: window.rewarioSupabase,
    supabaseUrl: window.REWARIO_SUPABASE_URL
  });
</script>
```

The browser client must use the public anon key and persisted user session. Never put a service-role key in frontend configuration.

## Scope
This is a reusable UI module, not a production page or a claim that the currently empty application shell is complete. It does not activate notification providers, send messages, change customer preferences, or deploy any Edge Function.
