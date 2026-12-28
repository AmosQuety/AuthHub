# Troubleshooting — Common Errors

redirect_uri_mismatch

- Cause: The `redirect_uri` supplied during token exchange doesn't match the `redirectUris` registered for the client.
- Symptom: `invalid_grant` or `invalid_request` with `Redirect URI mismatch`.
- Fix: Ensure the exact redirect URI (including trailing slash and scheme) is registered for the OAuth client.
- Prevention: Use canonical URLs and register all expected variants.

CORS: origin not allowed

- Cause: A browser app called AuthHub from an origin that isn't registered. AuthHub accepts its own dashboard origins (`ALLOWED_ORIGINS`) and the web origins of registered applications.
- Symptom: The browser reports a CORS error, and the server logs `CORS: origin '...' not allowed`.
- Fix: Register a redirect URI on that origin (for example `https://app.example.com/auth/callback` allows `https://app.example.com`), or add the origin to the application's Allowed Web Origins in the Developer Portal or with `PATCH /api/v1/developer/clients/:id`. The origin must match exactly, including scheme and port.
- Note: Application origins get CORS without credentials. Send the access token in the `Authorization` header and don't rely on cookies. Apps that call AuthHub only from their own server never need this.

invalid_client

- Cause: Client ID not found or client_secret invalid for confidential clients.
- Symptom: `invalid_client` error from `/oauth/token`.
- Fix: Verify `client_id` and (for confidential) `client_secret` are correct. For confidential clients the secret is required.

invalid_grant

- Causes:
  - Authorization code expired or already used.
  - PKCE verification failed (wrong `code_verifier`).
  - Refresh token invalid or session revoked.
- Fix:
  - Ensure code exchange happens within 10 minutes and code not reused.
  - Verify code_verifier to code_challenge generation (S256 base64url).
  - Check session existence in `sessions` table.

invalid_scope

- Cause: Client requested scopes not permitted.
- Fix: Request only scopes allowed for the client and registered scopes. Check `oauth_clients.scopes`.

expired_token / invalid_token

- Cause: Access token expired or invalid signature.
- Fix: Use a valid access token; refresh it using refresh token flow.

user_not_found

- Cause: Token references a user that was deleted or session belongs to an account not present.
- Fix: Ensure the user exists; check user deletion/tenant scoping.

session_expired

- Cause: Session `expiresAt` passed or session deleted during refresh.
- Fix: Reauthenticate the user to create a new session.

How to debug

- Use the `/health` endpoint to verify DB and Redis connectivity (`/health`).
- Check logs produced by `backend/src/core/logger.ts`.
- When debugging token verification issues, inspect JWKS and ensure `kid` matches keys used to sign tokens.

Source references

- Authorization controller: [backend/src/modules/oauth/controller.ts](https://github.com/AmosQuety/AuthHub/blob/main/backend/src/modules/oauth/controller.ts)
- Crypto & token helpers: [backend/src/core/crypto.ts](https://github.com/AmosQuety/AuthHub/blob/main/backend/src/core/crypto.ts)