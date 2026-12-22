import { Request, Response } from "express";
import crypto from "crypto";
import prisma from "../../db/client.js";
import redis from "../../db/redis.js";
import { generateTokens, hashPassword } from "../../core/crypto.js";
import { AuditService } from "../../core/audit.js";
import { webhookService } from "../../services/webhook.service.js";

// ---------------------------------------------------------------------------
// Shared session issuing for every way of signing in (password, TOTP,
// emailed code, passkey), so each one gets the same tokens, cookie, audit
// entry, webhook and response shape.
// ---------------------------------------------------------------------------

export type LoginMethod = "password" | "totp" | "email_code" | "passkey" | "recovery_code";

export interface LoginUser {
  id: string;
  email: string;
  name: string | null;
  emailVerified: boolean;
  roles: string[];
  tenantId: string | null;
}

export interface IssueSessionOptions {
  /** The tenant client_id the user signed in through, if any. */
  clientId?: string;
  riskScore?: number;
  /** How the user proved who they are, for the audit log. */
  method: LoginMethod;
  /** Factors used, e.g. ["password", "totp"]. */
  factors?: string[];
}

export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const requestDeviceInfo = (req: Request): string => {
  const userAgent = req.headers["user-agent"];
  return Array.isArray(userAgent) ? userAgent[0] : userAgent || "unknown";
};

export async function issueLoginSession(req: Request, res: Response, user: LoginUser, opts: IssueSessionOptions) {
  const ipAddress = req.ip || "unknown";
  const deviceInfo = requestDeviceInfo(req);
  const sessionId = crypto.randomUUID();

  const entitlements = await prisma.entitlement.findMany({
    where: { userId: user.id, status: "active" },
    select: { planId: true },
  });
  const entitlementScopes = entitlements.map((e) => `plan:${e.planId}`);

  const { accessToken, refreshToken } = await generateTokens(
    user.id,
    sessionId,
    [],
    user.roles,
    user.name,
    undefined,
    entitlementScopes,
    user.email,
    opts.clientId ? undefined : "developer"
  );
  const refreshTokenHash = await hashPassword(refreshToken);

  await prisma.session.create({
    data: {
      id: sessionId,
      userId: user.id,
      refreshTokenHash,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
      deviceInfo,
      ipAddress,
      riskScore: opts.riskScore ?? 0,
    },
  });

  await redis.setex(
    `hub:user:${user.id}:profile`,
    3600,
    JSON.stringify({ id: user.id, email: user.email, emailVerified: user.emailVerified, roles: user.roles })
  );

  AuditService.log({
    userId: user.id,
    action: "LOGIN",
    status: "SUCCESS",
    ipAddress,
    deviceInfo,
    details: { riskScore: opts.riskScore ?? 0, sessionId, method: opts.method, factors: opts.factors ?? [opts.method] },
  });

  res.cookie("refreshToken", refreshToken, {
    httpOnly: true,
    path: "/",
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: SESSION_TTL_MS,
  });
  res.set("Cache-Control", "no-store");
  res.set("Pragma", "no-cache");

  webhookService.emit({
    event: "login.success",
    payload: { id: user.id, email: user.email, sessionId, ipAddress, deviceInfo, method: opts.method },
    tenantId: user.tenantId || undefined,
  });

  return {
    message: "Login successful",
    accessToken,
    // OAuth-style aliases for API clients that expect snake_case.
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: 900,
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      emailVerified: user.emailVerified,
      roles: user.roles,
      sid: sessionId,
    },
  };
}
