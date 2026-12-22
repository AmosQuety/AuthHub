# POST /api/v1/auth/introspect

Purpose

Check whether a token is active and return a small subset of claims (RFC 7662).

Authentication

The caller must authenticate as a confidential OAuth client, in one of two ways:

- `Authorization: Basic base64(client_id:client_secret)` (client_secret_basic)
- `client_id` and `client_secret` in the body (client_secret_post)

Public clients cannot keep a secret and are refused. Verify tokens locally against the JWKS instead.

Request schema

- Method: POST
- Content-Type: `application/json`
- Body:

```json
{
  "token": "<jwt>"
}
```

Response schema

- 200 OK

Active token:

```json
{
  "active": true,
  "token_type": "access_token",
  "sub": "user-id",
  "exp": 1234567890,
  "iat": 1234567000,
  "scopes": [],
  "client_id": "client-id",
  "roles": ["USER"]
}
```

Inactive token:

```json
{
  "active": false
}
```

Error examples

- 400 Bad Request

```json
{ "error": "invalid_request", "error_description": "token is required" }
```

- 401 Unauthorized (missing or wrong client credentials, or a public client)

```json
{ "error": "invalid_client" }
```

Security notes

- The endpoint does not expose full token contents.
- Invalid, expired, or incorrectly signed tokens are reported as `active: false`.
- A user's token is also `active: false` once its session is revoked or signed out.

Common mistakes

- Using this as a replacement for signature verification in a protected resource server. Local JWT verification via JWKS is still preferred for resource servers.
- Expecting full user profile data; this endpoint only exposes limited claims.

Related endpoints

- `POST /api/v1/auth/revoke`
- `GET /api/v1/oidc/.well-known/jwks.json`
- `GET /api/v1/oidc/userinfo`

Source

- [backend/src/modules/auth/controller.ts](https://github.com/AmosQuety/AuthHub/blob/main/backend/src/modules/auth/controller.ts)