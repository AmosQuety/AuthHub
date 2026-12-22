# Webhook Events

AuthHub uses webhook events to notify external systems of important account changes.

Events

| Event | Sent when | Payload fields |
|---|---|---|
| `user.created` | A user registers. | `id`, `email`, `name`, `tenantId`, `createdAt` |
| `login.success` | A sign-in finishes, by password, second step or passkey. | `id`, `email`, `sessionId`, `ipAddress`, `deviceInfo`, `method` |
| `session.revoked` | Sessions end: logout, revoking one or all other sessions, token revocation, password change or reset, or refresh-token reuse. | `userId`, `sessionId` (null when several end), `reason`, `count` |
| `mfa.enabled` | A user turns on an authenticator app. | `userId`, `method` |

`session.revoked` reasons: `logout`, `user_revoked`, `user_revoked_others`, `token_revoked`, `password_changed`, `password_reset`, `refresh_token_reuse`.

Every request body looks like this:

```json
{
  "id": "evt-uuid",
  "timestamp": "2026-12-21T10:00:00.000Z",
  "event": "session.revoked",
  "payload": { "userId": "…", "sessionId": "…", "reason": "logout", "count": 1 }
}
```

Events reach the endpoints of the user's tenant (app). Users outside any app reach platform-wide endpoints, which only admins can create.

Billing events derived from Stripe webhook processing (subscription created, updated or deleted) update entitlements; billing is switched off in the current build.

Recommended consumer behavior

- Each event is delivered once, with a 10-second timeout. There are no automatic retries yet, so check the delivery log for failures.
- De-duplicate using your own event id or a deterministic key from the payload.
- Return 2xx quickly and process asynchronously when possible.

Related pages

- [Overview](overview.md)
- [Management](management.md)
- [Security](security.md)

Source

- [backend/src/modules/auth/controller.ts](https://github.com/AmosQuety/AuthHub/blob/main/backend/src/modules/auth/controller.ts)
- [backend/src/services/webhook.service.ts](https://github.com/AmosQuety/AuthHub/blob/main/backend/src/services/webhook.service.ts)
- [backend/src/modules/billing/webhook.ts](https://github.com/AmosQuety/AuthHub/blob/main/backend/src/modules/billing/webhook.ts)
