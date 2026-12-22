# Webhook Management

## POST /api/v1/webhooks/mgmt

Create a webhook endpoint for one app (tenant).

Request schema

```json
{
  "tenantId": "<your app's tenant id>",
  "url": "https://app.example.com/webhooks/authhub",
  "events": ["user.created", "login.success"],
  "description": "Notify our app of AuthHub activity"
}
```

Response schema

- 201 Created with the created `WebhookEndpoint` record.

## GET /api/v1/webhooks/mgmt

List the webhook endpoints of one app: `GET /api/v1/webhooks/mgmt?tenantId=<tenant id>`.

Response schema

- 200 OK with an array of webhook endpoints including delivery counts.

## DELETE /api/v1/webhooks/mgmt/:id

Delete a webhook endpoint owned by the current tenant.

Response schema

- 204 No Content on success.

## GET /api/v1/webhooks/mgmt/:id/deliveries

Return the latest deliveries for a webhook endpoint.

Response schema

- 200 OK with delivery records.

Security notes

- All management endpoints require authentication.
- `tenantId` is required. You can manage an app's endpoints if you own the tenant or one of its OAuth clients. Admins can also manage them, and only admins can omit `tenantId` to manage platform-wide endpoints.
- `url` must be `https://` (plain `http://localhost` is allowed outside production). `events` must be names from [Events](events.md).
- The Developer Portal's tenant settings also manage one endpoint per app, signed with the tenant's webhook secret.

Related pages

- [Overview](overview.md)
- [Security](security.md)

Source

- [backend/src/modules/webhooks/controller.ts](https://github.com/AmosQuety/AuthHub/blob/main/backend/src/modules/webhooks/controller.ts)
