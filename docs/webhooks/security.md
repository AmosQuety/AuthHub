# Webhook Security

Webhook endpoints are security-sensitive because they can trigger changes in your application.

Best practices

- Verify each incoming request with the endpoint secret: the `X-AuthHub-Signature` header is the hex HMAC-SHA256 of the raw request body. Compare it in constant time before trusting the event.
- Use HTTPS for every delivery target.
- Reject unsigned or malformed requests.
- Store webhook secrets securely and rotate them when a tenant or consumer is compromised.
- Monitor delivery logs for repeated failures and unexpected status codes.

Tenant scoping

- Endpoints belong to one app (tenant) and receive only that app's users' events.
- Only the app's owners and admins can list, add or delete its endpoints or read its delivery log.

Retry behavior

- Each event is sent once, with a 10-second timeout. Automatic retries are not built yet.
- Every attempt is recorded in the delivery log, with the status code or error.
- Build idempotent receivers anyway, using the event `id`, so retries can be added later safely.

Stripe webhook note

- Stripe webhooks are handled separately and require raw-body signature verification.

Related pages

- [Overview](overview.md)
- [Management](management.md)
- [Events](events.md)
- [Billing Stripe Webhook](../billing/stripe-webhook.md)

Source

- [backend/src/modules/webhooks/controller.ts](https://github.com/AmosQuety/AuthHub/blob/main/backend/src/modules/webhooks/controller.ts)
- [backend/src/modules/billing/webhook.ts](https://github.com/AmosQuety/AuthHub/blob/main/backend/src/modules/billing/webhook.ts)
