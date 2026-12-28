# Operations Guide

This guide covers environment variables, deployment, monitoring, logging, scaling, backups, and production considerations.

Environment variables (key)

- `DATABASE_URL` — runtime database connection (transaction pooler). See Prisma datasource in `backend/prisma/schema.prisma`.
- `DIRECT_URL` — direct DB connection for migrations (Prisma migrate).
- `JWT_PRIVATE_KEY` — RS256 private key (PKCS#8 PEM). Required.
- `JWT_PUBLIC_KEY` — RS256 public key (SPKI PEM). Required.
- `JWT_PREVIOUS_PUBLIC_KEYS` — optional. Public keys from before a key rotation, separated by `|`. They stay in the JWKS and keep verifying older tokens. See "Rotating signing keys" below.
- `ENCRYPTION_KEY` — key for secrets stored encrypted, such as tenant SMTP passwords. Required in production and must never change, or stored secrets become unreadable. Generate with `openssl rand -hex 32`.
- `ARGON2_PEPPER` — optional static pepper for Argon2 hashing.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` — platform mail server. Tenants can set their own in the Developer Portal; their mail falls back to this one if theirs fails.
- `BASE_URL` — canonical base URL for discovery and token `iss` claim.
- `CLIENT_URL` / `FRONTEND_URL` — frontend base URL for social login redirects.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` — Google OAuth credentials (if using social logins).
- `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` — GitHub OAuth credentials.
- `REDIS_URL` — Redis connection string.
- `NODE_ENV` — runtime environment (production/test/development).

Deployment

- Containerize the server (Dockerfile exists under `backend/Dockerfile`).
- Ensure secrets are provided via a secure secret store (Kubernetes Secrets, cloud provider secret manager).
- Use `BASE_URL` matching the externally accessible host (used in token `iss` and OIDC discovery).

Rotating signing keys

1. Move the current `JWT_PUBLIC_KEY` value into `JWT_PREVIOUS_PUBLIC_KEYS`.
2. Generate a new pair (`node backend/scripts/generate-keys.mjs`), set `JWT_PRIVATE_KEY` and `JWT_PUBLIC_KEY`, and deploy.
3. After 7 days (the refresh token lifetime), remove the old key from `JWT_PREVIOUS_PUBLIC_KEYS`.

Nobody is signed out: tokens signed with the old key keep verifying, and the JWKS publishes both keys so resource servers can verify them too.

Scaling

- Stateless portions (token verification, oauth flows) scale horizontally.
- Ensure Redis and Postgres scale appropriately for sessions and auth-code lookups.
- Use connection pooling for Postgres (Prisma recommendations) and a managed Redis for high availability.

Logging & Monitoring

- Server logs are emitted via `backend/src/core/logger.ts` (structured logs). Integrate with centralized logging (e.g., Datadog, ELK).
- Monitor key metrics: login rate, token exchange rate, refresh rate, failed login attempts, rate-limit triggers.

Backups & Recovery

- Regular backups of Postgres using provider snapshot tools.
- For accidental data loss, restore from point-in-time or the latest snapshot and re-run migrations.
- Redis stores ephemeral auth codes only; if lost, affected in-progress authorizations will fail but are safe to retry.

Maintenance & Key Rotation

- Rotate `JWT_PRIVATE_KEY` by publishing a new JWK in JWKS and supporting both keys during transition until old access tokens expire.
- Rotate database credentials and client secrets carefully; when rotating client secrets, use the developer `rotate` endpoint: `POST /api/v1/developer/clients/{clientId}/rotate`.

Health checks & Keep-alive

- `/health` endpoint performs DB and Redis checks. Use it for orchestration health checks.
- The server has a cron job to ping DB and Redis periodically (`runKeepAlive` in `backend/src/index.ts`).

Security Best Practices for Operations

- Use HTTPS everywhere and HSTS.
- Use secure cookie flags in production (HttpOnly, Secure, SameSite as appropriate).
- Protect admin and developer routes behind strong access controls.
- Limit origins via `ALLOWED_ORIGINS`. It only needs AuthHub's own dashboard: browser apps are allowed from the web origins registered on each application (their Allowed Web Origins, or else the origins of their redirect URIs), without credentials. Changes to an app apply at once on the instance that made them and within a minute on others.

See source code references:

- Entrypoint & health: [backend/src/index.ts](https://github.com/AmosQuety/AuthHub/blob/main/backend/src/index.ts)
- Logger: [backend/src/core/logger.ts](https://github.com/AmosQuety/AuthHub/blob/main/backend/src/core/logger.ts)
- Prisma schema: [backend/prisma/schema.prisma](https://github.com/AmosQuety/AuthHub/blob/main/backend/prisma/schema.prisma)