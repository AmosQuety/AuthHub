# MFA Enforcement

A sign-in needs a second step when any of these is true:

- The user has turned on an authenticator app (TOTP) or registered a passkey.
- The user's tenant has **Require MFA** turned on.
- The risk engine scores the sign-in at 40 or more (80 or more is blocked outright). See [Risk-based authentication](risk-based-auth.md).

Second factors offered

| Method | When it is offered |
|---|---|
| `totp` | The user has an enabled authenticator app. |
| `passkey` | The user has a passkey and the tenant allows passkeys. |
| `email_code` | Only when the user has neither, so a risky sign-in or a tenant policy never locks them out. A 6-digit code is emailed straight away and expires in 5 minutes. |

Flow

1. `POST /api/v1/auth/login` (or a Google/GitHub sign-in) returns:

```json
{
  "status": "mfa_required",
  "mfaRequired": true,
  "mfa_token": "<5-minute token>",
  "mfaToken": "<same token>",
  "methods": ["totp", "passkey"],
  "emailCodeSent": false
}
```

   Social sign-in redirects to `/mfa-challenge?mfa_token=…&methods=…` instead.

2. Finish with one of:
   - `POST /api/v1/auth/mfa/totp/challenge` with `{ "mfa_token", "code" }`
   - `POST /api/v1/auth/mfa/email/challenge` with `{ "mfa_token", "code" }` (`POST /api/v1/auth/mfa/email/send` sends a new code)
   - `POST /api/v1/auth/passkey/auth/options` then `/auth/passkey/auth/verify`, each with `{ "mfa_token" }`

3. Success returns the same body as a normal sign-in (`accessToken`, `user`, refresh cookie).

Safeguards

- The mfa token only proves the password step. It is refused as a Bearer token, and it works for one completed sign-in only.
- Challenge endpoints are rate limited (10 failed attempts per 15 minutes per IP), and each emailed code allows 5 tries.
- Tenant **Allow passkeys** turned off hides and refuses passkey sign-in for that tenant's users.

Source

- [backend/src/modules/mfa/stepUp.ts](https://github.com/AmosQuety/AuthHub/blob/main/backend/src/modules/mfa/stepUp.ts)
- [backend/src/modules/mfa/controller.ts](https://github.com/AmosQuety/AuthHub/blob/main/backend/src/modules/mfa/controller.ts)
- [backend/src/modules/passkey/controller.ts](https://github.com/AmosQuety/AuthHub/blob/main/backend/src/modules/passkey/controller.ts)
