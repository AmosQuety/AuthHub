# AuthHub — Task List

Last checked against the code: 22 December 2026 (branch `fix/security-items`).

The original March 2026 task list (Phases 0–12) is complete apart from the items under **Still open**. This file replaces it, and the duplicate `authhub_task_list.txt` is removed.

---

## What is built

| Area | Status | Where |
|---|---|---|
| Email/password register, login, logout, `/me` | ✅ | `backend/src/modules/auth` |
| Refresh token rotation with family revocation on reuse | ✅ | `auth/controller.ts` `refresh` |
| Zod validation, Redis-backed rate limits, per-account brute-force lockout | ✅ | `middlewares/validate.ts`, `middlewares/rateLimiter.ts` |
| OAuth 2.0 authorization code + PKCE, refresh_token and client_credentials grants | ✅ | `modules/oauth` |
| Public (PKCE-only) and confidential clients; `client_secret_basic` and `client_secret_post` | ✅ | `oauth/controller.ts` `token` |
| OIDC discovery, JWKS (with key rotation), userinfo, ID tokens with scopes and nonce | ✅ | `modules/oidc`, `core/crypto.ts` |
| Token introspection and revocation | ✅ | `auth/router.ts` |
| Google and GitHub sign-in | ✅ | `auth/social.ts` |
| TOTP enrollment and sign-in challenge | ✅ | `modules/mfa`, `core/totp.ts` |
| Passkeys: registration, passwordless sign-in, and second step | ✅ | `modules/passkey`, frontend `lib/passkey.ts` |
| Emailed sign-in code as fallback second step | ✅ | `mfa/stepUp.ts` |
| Risk engine (new country, new device) with step-up at 40 and block at 80 | ✅ | `core/riskEngine.ts` |
| Tenants: branding, custom domain, require-MFA and allow-passkeys policies (enforced) | ✅ | `modules/tenant`, `mfa/stepUp.ts` |
| Tenant white-label email through the tenant's own SMTP server | ✅ | `core/mailer.ts` |
| RBAC (USER/ADMIN), admin console, impersonation with `act` claim, root API keys | ✅ | `modules/admin` |
| Developer Portal: apps, secret rotation, tenant settings, stats | ✅ | `modules/developer` |
| Webhooks: tenant-scoped endpoints, HMAC signatures, delivery log | ✅ | `modules/webhooks`, `services/webhook.service.ts` |
| Events: `user.created`, `login.success`, `session.revoked`, `mfa.enabled` | ✅ | see `docs/webhooks/events.md` |
| Email verification, forgot/reset/update password | ✅ | `auth/controller.ts` |
| Audit log, observability dashboard (funnel, heatmap, risk trends) | ✅ | `core/audit.ts`, `modules/observability` |
| Session manager (list, revoke one, revoke others) | ✅ | `auth/controller.ts` |
| Hosted UI (React): sign-in, register, MFA, passkeys, sessions, theming | ✅ | `frontend/frontend` |
| Docker, Nginx, Prisma migrations, docs site | ✅ | `backend/Dockerfile`, `backend/nginx`, `docs/` |
| CI: type-check, tests (own Postgres and Redis), frontend build, Docker image | ✅ | `.github/workflows/ci.yml` |
| Backend tests (61) | ✅ | `backend/src/tests` |

---

## Fixed on 21 December 2026 (merged into `main`)

- [x] TOTP codes were never really checked (otplib v13 `verify()` returns a Promise). Fixed in `core/totp.ts`.
- [x] `mfa_pending` and refresh tokens were accepted as Bearer tokens. Refused now.
- [x] An access token sent to `/auth/refresh` revoked every session. Refused now.
- [x] Any signed-in user could subscribe to platform-wide webhooks. Endpoints are tenant-scoped now.
- [x] MFA sign-in step: the web app and API disagreed on field names; roles were dropped after MFA; no rate limit.
- [x] Users sent to step-up with no MFA method were stuck. Emailed-code fallback added.
- [x] Passkey sign-in was registered but never usable from the web app.
- [x] Tenant `requireMfa` and `allowPasskeys` were saved but not enforced.
- [x] Developer Portal tenant settings failed to save (unknown `webhookUrl` column).
- [x] Tenant SMTP settings were stored but never used; `ENCRYPTION_KEY` fell back to a random per-restart key.
- [x] `session.revoked` was documented but never sent; webhooks slowed down login and registration.
- [x] Discovery advertised `client_secret_basic` but the token endpoint ignored it.
- [x] JWKS signing key rotation (`JWT_PREVIOUS_PUBLIC_KEYS`).
- [x] Forgot-password answered 500 when mail failed, revealing that the account exists.
- [x] CI sat in `backend/.github`, where GitHub never runs it.
- [x] Prisma schema drifted from migrations.

---

## Fixed on 22 December 2026 (branch `fix/security-items`)

- [x] **Account takeover through linking:** `mode=link&user_id=…` in the query let anyone link their own Google or GitHub account to any user. Linking now needs `POST /auth/:provider/link` while signed in.
- [x] **Social sign-in `state`** is now random, stored server-side, single-use and tied to an HttpOnly cookie (`auth/socialState.ts`), so it blocks login CSRF.
- [x] Only verified Google and GitHub email addresses are used to find or create an account.
- [x] **Recovery codes:** ten one-time codes when TOTP is turned on, remade from the MFA page, offered at sign-in (`core/recoveryCodes.ts`).
- [x] **Introspection** requires a confidential client's credentials and reports revoked sessions as inactive.
- [x] `backend/.env.production` is no longer tracked; `.env.production.example` holds the placeholders.

---

## Still open (most important first)

### Security
- [ ] **WebAuthn relying party ID** comes from `BASE_URL`'s hostname (`passkey/controller.ts`). If the API and the web app run on different hosts, add a `WEBAUTHN_RP_ID` setting.

### Reliability and performance
- [ ] **Webhook retries** with backoff (each event is sent once today).
- [ ] Store WebAuthn credentials in typed columns instead of a `id:key:counter` string (audit finding 11).
- [ ] Risk-trend analytics aggregate in the app instead of in SQL (audit finding 6).

### Code quality
- [ ] Replace the remaining `console.*` calls (79 outside tests) with the structured logger.
- [ ] Frontend lint reports about 140 problems, mostly `any` types.
- [ ] Move `@types/cookie-parser` and `@types/node-cron` to devDependencies (audit finding 15).

### Product decisions
- [ ] **Billing.** Stripe billing code exists but is switched off in both backend (`index.ts`) and frontend (`App.user.tsx`). Decide whether to turn it on.
- [ ] **SDKs.** `@authhub/react` / `@authhub/node` from the production-readiness report. Today the docs point to standard OAuth libraries.
