import { Request, Response, NextFunction } from "express";
import { generateTotpSecret, verifyTotpCode, totpKeyUri } from "../../core/totp.js";

import * as qrcode from "qrcode";
import prisma from "../../db/client.js";
import { verifyMfaToken, generateTokens, hashPassword } from "../../core/crypto.js";
import { webhookService } from "../../services/webhook.service.js";
import { AuditService } from "../../core/audit.js";
import { issueLoginSession } from "../auth/session.js";
import { readMfaToken, consumeMfaToken, mfaTokenFrom, sendEmailCode, verifyEmailCode, type MfaContext } from "./stepUp.js";

// --- ENROLL TOTP ---
export const enrollTotp = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const userId = req.user?.sub;
        if (!userId) {
            res.status(401).json({ error: "Unauthorized" });
            return;
        }

        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (!user || !user.email) {
            res.status(404).json({ error: "User or email not found" });
            return;
        }

        const appName = "AuthHub";
        
        // Check if TOTP is already enabled
        const existingMfa = await prisma.mfaMethod.findFirst({
            where: { userId, type: "totp" }
        });

        if (existingMfa && existingMfa.enabled) {
            res.status(400).json({ error: "TOTP is already enabled for this account" });
            return;
        }

        const secret = generateTotpSecret();
        const otpauthUrl = totpKeyUri(secret, user.email, appName);
        const qrCodeDataUri = await qrcode.toDataURL(otpauthUrl);

        // Save un-enabled secret
        if (existingMfa) {
            await prisma.mfaMethod.update({
                where: { id: existingMfa.id },
                data: { secret, enabled: false }
            });
        } else {
            await prisma.mfaMethod.create({
                data: {
                    userId,
                    type: "totp",
                    secret,
                    enabled: false
                }
            });
        }

        res.json({
            secret, // Usually shouldn't expose, but good for manual entry in authenticator apps
            qrCodeDataUri,
            message: "Scan this QR code with your authenticator app, then call /verify with the generated code."
        });
    } catch (error) {
        next(error);
    }
};

// --- VERIFY & ENABLE TOTP ---
export const verifyTotp = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const userId = req.user?.sub;
        if (!userId) {
            res.status(401).json({ error: "Unauthorized" });
            return;
        }

        const { code } = req.body;
        if (!code) {
            res.status(400).json({ error: "Code is required" });
            return;
        }

        const mfa = await prisma.mfaMethod.findFirst({
            where: { userId, type: "totp" }
        });

        if (!mfa) {
            res.status(404).json({ error: "TOTP enrollment not found. Call /enroll first." });
            return;
        }

        if (mfa.enabled) {
            res.status(400).json({ error: "TOTP is already enabled." });
            return;
        }

        const isValid = verifyTotpCode(mfa.secret, code);

        if (!isValid) {
            res.status(400).json({ error: "Invalid TOTP code." });
            return;
        }

        // Mark as enabled
        await prisma.mfaMethod.update({
            where: { id: mfa.id },
            data: { enabled: true }
        });

        webhookService.emitForUser(userId, "mfa.enabled", { method: "totp" });

        res.json({ message: "TOTP successfully enabled." });
    } catch (error) {
        next(error);
    }
};

// ---------------------------------------------------------------------------
// Second step of sign-in. Each endpoint takes the mfa_token returned by
// /auth/login (or a social sign-in) and, on success, issues the same session
// and response body as a normal login.
// ---------------------------------------------------------------------------

const loadChallengeUser = (userId: string) =>
    prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, name: true, emailVerified: true, roles: true, tenantId: true },
    });

const finishMfaLogin = async (req: Request, res: Response, ctx: MfaContext, method: "totp" | "email_code") => {
    const user = await loadChallengeUser(ctx.userId);
    if (!user) {
        res.status(401).json({ error: "Invalid MFA token" });
        return;
    }
    if (!(await consumeMfaToken(ctx))) {
        res.status(401).json({ error: "Invalid or expired MFA token" });
        return;
    }
    const body = await issueLoginSession(req, res, user, {
        clientId: ctx.clientId,
        riskScore: ctx.riskScore,
        method,
        factors: ["password", method],
    });
    res.json(body);
};

const readContext = async (req: Request, res: Response): Promise<MfaContext | null> => {
    try {
        return await readMfaToken(mfaTokenFrom(req));
    } catch {
        res.status(401).json({ error: "Invalid or expired MFA token" });
        return null;
    }
};

// --- CHALLENGE TOTP (DURING LOGIN) ---
export const challengeTotp = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const { code } = req.body;
        if (!mfaTokenFrom(req) || !code) {
            res.status(400).json({ error: "mfa_token and code are required" });
            return;
        }

        const ctx = await readContext(req, res);
        if (!ctx) return;

        const mfa = await prisma.mfaMethod.findFirst({
            where: { userId: ctx.userId, type: "totp", enabled: true }
        });
        if (!mfa) {
            res.status(400).json({ error: "TOTP not enabled for this user" });
            return;
        }

        const isValid = verifyTotpCode(mfa.secret, code);
        if (!isValid) {
            AuditService.log({ userId: ctx.userId, action: "MFA_CHALLENGE", status: "FAILURE", ipAddress: req.ip || "unknown", details: { method: "totp" } });
            res.status(400).json({ error: "Invalid TOTP code" });
            return;
        }

        await finishMfaLogin(req, res, ctx, "totp");
    } catch (error) {
        next(error);
    }
};

// --- EMAILED CODE (fallback when the user has no authenticator app or passkey) ---
export const sendEmailChallenge = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const ctx = await readContext(req, res);
        if (!ctx) return;

        if (!ctx.methods.includes("email_code")) {
            res.status(400).json({ error: "Email codes are not available for this sign-in" });
            return;
        }

        await sendEmailCode(ctx);
        res.json({ message: "We sent a sign-in code to your email." });
    } catch (error) {
        next(error);
    }
};

export const challengeEmail = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const { code } = req.body;
        if (!mfaTokenFrom(req) || !code) {
            res.status(400).json({ error: "mfa_token and code are required" });
            return;
        }

        const ctx = await readContext(req, res);
        if (!ctx) return;

        if (!ctx.methods.includes("email_code")) {
            res.status(400).json({ error: "Email codes are not available for this sign-in" });
            return;
        }

        if (!(await verifyEmailCode(ctx, String(code)))) {
            AuditService.log({ userId: ctx.userId, action: "MFA_CHALLENGE", status: "FAILURE", ipAddress: req.ip || "unknown", details: { method: "email_code" } });
            res.status(400).json({ error: "Invalid or expired code" });
            return;
        }

        await finishMfaLogin(req, res, ctx, "email_code");
    } catch (error) {
        next(error);
    }
};
