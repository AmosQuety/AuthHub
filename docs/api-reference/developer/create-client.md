# POST /api/v1/developer/clients

Purpose

Create an OAuth client and its isolated tenant space for the authenticated user.

Request schema

- Method: POST
- Authorization: `Bearer <access_token>`
- Body:

```json
{
  "name": "My App",
  "redirectUris": ["https://app.example.com/callback"],
  "allowedOrigins": ["https://app.example.com"],
  "isConfidential": true
}
```

- `allowedOrigins` (optional): browser origins allowed to call AuthHub directly (CORS), such as a single-page app that exchanges the login code for tokens. Leave it out to use the origins of `redirectUris`; in this example that's `https://app.example.com` either way. Each entry must be `https://host[:port]`, or `http://` only for `localhost` and `127.0.0.1`, with no path or wildcard. At most 20.

Response schema

- 201 Created

```json
{
  "message": "Application registered. A new isolated tenant space has been provisioned.",
  "client": {
    "clientId": "uuid",
    "name": "My App",
    "redirectUris": ["https://app.example.com/callback"],
    "allowedOrigins": ["https://app.example.com"],
    "effectiveOrigins": ["https://app.example.com"],
    "isPublic": false,
    "tenantId": "tenant-id",
    "clientSecret": "shown-once"
  },
  "tenant": {
    "id": "tenant-id",
    "name": "My App",
    "clientId": "tenant-slug"
  }
}
```

Error examples

- 400 Bad Request when name or redirectUris are missing, or an entry in allowedOrigins isn't a valid origin
- 409 Conflict when a duplicate app name exists

Security notes

- The secret is shown once at creation time.
- A new tenant is provisioned atomically with the client.
- The authenticated user becomes the client owner.
- `effectiveOrigins` is what AuthHub actually allows for browser calls. Those origins get CORS without credentials (no cookies), so browser apps must send their access token as a bearer token.

Common mistakes

- Losing the client secret after creation.
- Treating the client id and tenant slug as the same value; they are distinct.

Related endpoints

- `GET /api/v1/developer/clients`
- `POST /api/v1/developer/clients/:id/rotate`

Source

- [backend/src/modules/developer/controller.ts](https://github.com/AmosQuety/AuthHub/blob/main/backend/src/modules/developer/controller.ts)
