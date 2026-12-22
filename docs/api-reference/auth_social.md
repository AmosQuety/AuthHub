# Social Login Endpoints

AuthHub supports Google and GitHub social login integrations.

Endpoints

- `GET /api/v1/auth/google` — Redirects to Google OAuth consent screen.
- `GET /api/v1/auth/google/callback` — Google OAuth callback handler.
- `GET /api/v1/auth/github` — Redirects to GitHub OAuth consent screen.
- `GET /api/v1/auth/github/callback` — GitHub OAuth callback handler.
- `POST /api/v1/auth/{google|github}/link` — Signed in (Bearer). Returns `{ "url": "…" }`, a one-time address (valid 60 seconds) that starts linking the provider to the signed-in account. Open it in the browser.

Behavior

- The `state` sent to the provider is a random value. What it stands for (tenant `client_id`, sign-in or link, the user being linked) is kept server-side for 10 minutes and can be used once. The same value is set in an HttpOnly `hub_oauth_state` cookie, and the callback refuses a state that does not match it (`/login?error=invalid_state`), which blocks login CSRF.
- Linking only works through the one-time address from `POST …/link`. A `mode` or `user_id` in the query string is ignored.
- Only a verified email address from Google or GitHub is used to find or create the account. Otherwise the callback redirects to `/login?error=unverified_email`.
- Callback handlers exchange the provider code for an access token, fetch the profile, and upsert the `User` and `AuthProvider` records. They create a `Session`, set `refreshToken` (HttpOnly) and `accessToken` (short-lived) cookies, and redirect to the frontend.

Request (example redirect)

`GET /api/v1/auth/google?client_id=CLIENT`

Responses

- Redirect (302) to provider login page for initial redirect.
- On callback, the server redirects to FRONTEND URL with `access_token` in query for handover or to profile completion flows.

Implementation notes

- Google flow uses `GOOGLE_CLIENT_ID/SECRET` and callback URL configured via `GOOGLE_CALLBACK_URL`.
- GitHub flow uses `GITHUB_CLIENT_ID/SECRET` and callback URL configured via `GITHUB_CALLBACK_URL`.
- Auto-tenant behavior: when social login produces an email not previously known, the server may auto-provision a tenant and user when no `client_id` tenant scope is present.

Security

- Before this change, `mode=link&user_id=…` in the query string let anyone link their own Google or GitHub account to any user id, and then sign in as that user. Linking now requires a signed-in request.
- A provider identity already linked to another user cannot be linked again.

Source

- `backend/src/modules/auth/social.ts`