import { Request } from "express";
import crypto from "crypto";
import prisma from "../../db/client.js";
import redis from "../../db/redis.js";
import { generateMfaToken, verifyMfaToken } from "../../core/crypto.js";
import { sendMail, brandName, type MailTenant } from "../../core/mailer.js";
import logger from "../../core/logger.js";
import { countRecoveryCodes } from "../../core/recoveryCodes.js";

// ---------------------------------------------------------------------------
// Second-factor (step-up) helpers shared by password, social and passkey
// sign-in.
//
// Methods offered at the challenge:
//   - "totp"       when the user has enabled an authenticator app
//   - "passkey"    when the user has a passkey and the tenant allows passkeys
//   - "email_code" only when the user has neither, as a fallback so a risky
//                  sign-in or a tenant that requires MFA never locks them out
//   - "recovery_code" alongside a strong factor, when the user still has
//                  unused recovery codes (lost phone or passkey)
// ---------------------------------------------------------------------------

export type SecondFactor = "totp" | "passkey" | "email_code" | "recovery_code";

export interface TenantPolicy {
  requireMfa: boolean;
  allowPasskeys: boolean;
}

export const RISK_STEP_UP_THRESHOLD = 40;
const EMAIL_CODE_TTL_SECONDS = 5 * 60;
const EMAIL_CODE_MAX_ATTEMPTS = 5;

/** The tenant whose policy applies: the one signed in through, else the user's own. */
export async function loadTenantForPolicy(clientId: string | undefined, userTenantId: string | null) {
  if (clientId) {
    const t = await prisma.tenant.findUnique({ where: { clientId } });
    if (t) return t;
  }
  if (userTenantId) {
    return prisma.tenant.findUnique({ where: { id: userTenantId } });
  }
  return null;
}

export const policyOf = (tenant: { requireMfa?: boolean; allowPasskeys?: boolean } | null): TenantPolicy => ({
  requireMfa: tenant?.requireMfa ?? false,
  allowPasskeys: tenant?.allowPasskeys ?? true,
});

/** The strong second factors this user can use under this tenant policy. */
export async function strongFactorsFor(userId: string, policy: TenantPolicy): Promise<SecondFactor[]> {
  const methods = await prisma.mfaMethod.findMany({
    where: { userId, enabled: true },
    select: { type: true },
  });
  const factors: SecondFactor[] = [];
  if (methods.some((m) => m.type === "totp")) factors.push("totp");
  if (policy.allowPasskeys && methods.some((m) => m.type === "webauthn")) factors.push("passkey");
  return factors;
}

/**
 * Decides whether a sign-in needs a second factor and which ones to offer.
 * Returns null when no second factor is needed.
 */
export async function secondFactorsNeeded(
  userId: string,
  policy: TenantPolicy,
  riskScore: number
): Promise<SecondFactor[] | null> {
  const strong = await strongFactorsFor(userId, policy);
  const required = strong.length > 0 || policy.requireMfa || riskScore >= RISK_STEP_UP_THRESHOLD;
  if (!required) return null;
  if (strong.length === 0) return ["email_code"];
  if ((await countRecoveryCodes(userId)) > 0) return [...strong, "recovery_code"];
  return strong;
}

export interface MfaContext {
  userId: string;
  jti: string;
  clientId?: string;
  riskScore: number;
  methods: SecondFactor[];
}

/** Verifies an mfa_token and returns its sign-in context. Throws when invalid or already used. */
export async function readMfaToken(token: unknown): Promise<MfaContext> {
  if (typeof token !== "string" || !token) throw new Error("mfa_token is required");
  const payload = await verifyMfaToken(token);
  if (!payload.sub || !payload.jti) throw new Error("Invalid MFA token payload");
  if (await redis.exists(`hub:mfa:used:${payload.jti}`)) throw new Error("MFA token already used");
  return {
    userId: payload.sub,
    jti: payload.jti,
    clientId: typeof payload.cid === "string" ? payload.cid : undefined,
    riskScore: typeof payload.risk === "number" ? payload.risk : 0,
    methods: Array.isArray(payload.methods) ? (payload.methods as SecondFactor[]) : [],
  };
}

/** Marks an mfa_token as spent so it cannot finish a second sign-in. Returns false if it was already spent. */
export async function consumeMfaToken(ctx: MfaContext): Promise<boolean> {
  const ok = await redis.set(`hub:mfa:used:${ctx.jti}`, "1", "EX", 10 * 60, "NX");
  return ok === "OK";
}

/** Reads the request body's mfa_token, accepting the camelCase name older UI builds sent. */
export const mfaTokenFrom = (req: Request): unknown => req.body?.mfa_token ?? req.body?.mfaToken;

const emailCodeKey = (jti: string) => `hub:mfa:email:${jti}`;
const hashCode = (code: string) => crypto.createHash("sha256").update(code).digest("hex");

/** Generates a 6-digit code for this mfa_token and emails it to the user. */
export async function sendEmailCode(ctx: MfaContext): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: ctx.userId } });
  if (!user) throw new Error("User not found");

  const tenant = (await loadTenantForPolicy(ctx.clientId, user.tenantId)) as MailTenant | null;
  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");

  await redis.setex(emailCodeKey(ctx.jti), EMAIL_CODE_TTL_SECONDS, JSON.stringify({ hash: hashCode(code), attempts: 0 }));

  await sendMail({
    to: user.email,
    subject: `Your sign-in code — ${brandName(tenant)}`,
    html: buildEmailCodeEmail(code, brandName(tenant)),
    tenant,
  });
}

/** Checks an emailed code. Each mfa_token allows a few attempts before the code is thrown away. */
export async function verifyEmailCode(ctx: MfaContext, code: unknown): Promise<boolean> {
  const raw = await redis.get(emailCodeKey(ctx.jti));
  if (!raw || typeof code !== "string") return false;
  const entry = JSON.parse(raw) as { hash: string; attempts: number };

  const given = Buffer.from(hashCode(code.trim()), "hex");
  const expected = Buffer.from(entry.hash, "hex");
  if (given.length === expected.length && crypto.timingSafeEqual(given, expected)) {
    await redis.del(emailCodeKey(ctx.jti));
    return true;
  }

  entry.attempts += 1;
  if (entry.attempts >= EMAIL_CODE_MAX_ATTEMPTS) {
    await redis.del(emailCodeKey(ctx.jti));
  } else {
    const ttl = await redis.ttl(emailCodeKey(ctx.jti));
    await redis.setex(emailCodeKey(ctx.jti), Math.max(ttl, 1), JSON.stringify(entry));
  }
  return false;
}

/** Builds the JSON body that tells a client a second factor is required. */
export async function mfaRequiredResponse(
  userId: string,
  methods: SecondFactor[],
  context: { clientId?: string; riskScore?: number }
) {
  const mfaToken = await generateMfaToken(userId, { ...context, methods });
  let emailCodeSent = false;

  // With only the email fallback available, send the code straight away.
  if (methods.length === 1 && methods[0] === "email_code") {
    try {
      const ctx = await readMfaToken(mfaToken);
      await sendEmailCode(ctx);
      emailCodeSent = true;
    } catch (err) {
      logger.error({ err, userId }, "mfa_email_code_send_failed");
    }
  }

  return {
    status: "mfa_required",
    mfaRequired: true,
    mfa_token: mfaToken,
    mfaToken,
    methods,
    emailCodeSent,
    message: "A second sign-in step is required.",
  };
}

export const buildEmailCodeEmail = (code: string, brand: string): string => `
<div style="font-family:sans-serif;max-width:500px;margin:auto">
  <h2>Your ${brand} sign-in code</h2>
  <p>Enter this code to finish signing in. It expires in <strong>5 minutes</strong>.</p>
  <p style="font-size:2em;font-weight:bold;letter-spacing:0.3em">${code}</p>
  <p style="color:#666;font-size:0.85em;margin-top:24px">
    If you didn't try to sign in, someone may know your password. Change it as soon as you can.
  </p>
</div>`;
