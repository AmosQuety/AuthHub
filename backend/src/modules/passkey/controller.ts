import { Request, Response, NextFunction } from "express";
import {
    generateRegistrationOptions,
    verifyRegistrationResponse,
    generateAuthenticationOptions,
    verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import type { GenerateRegistrationOptionsOpts, GenerateAuthenticationOptionsOpts } from "@simplewebauthn/server";
import { isoBase64URL, isoUint8Array } from "@simplewebauthn/server/helpers";
import prisma from "../../db/client.js";
import redis from "../../db/redis.js";
import { issueLoginSession } from "../auth/session.js";
import { readMfaToken, consumeMfaToken, mfaTokenFrom, loadTenantForPolicy, policyOf, type MfaContext } from "../mfa/stepUp.js";

// Relying Party Configuration
const rpName = "AuthHub";
const rpID = (() => { try { return process.env.BASE_URL ? new URL(process.env.BASE_URL).hostname : "localhost"; } catch { return "localhost"; } })();
const origin = process.env.FRONTEND_URL || `http://${rpID}:3001`;

// --- REGISTRATION FLOW ---

export const getRegistrationOptions = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const userId = req.user?.sub;
        if (!userId) {
            res.status(401).json({ error: "Unauthorized" });
            return;
        }

        const user = await prisma.user.findUnique({
            where: { id: userId },
            include: { mfaMethods: { where: { type: "webauthn" } } }
        });

        if (!user) {
            res.status(404).json({ error: "User not found" });
            return;
        }

        const { email } = user;

        // Build list of existing credentials to exclude them
        const excludeCredentials = user.mfaMethods.map((mfa: any) => ({
            id: mfa.secret.split(":")[0], // Keep as base64url encoded string
            type: "public-key" as const,
        }));

        const options: GenerateRegistrationOptionsOpts = {
            rpName,
            rpID,
            userID: isoUint8Array.fromUTF8String(userId),
            userName: email,
            // Require user verification (biometrics, PIN, etc)
            authenticatorSelection: {
                userVerification: "preferred",
                // residentKey: 'required' for true passwordless/discoverable credentials
                residentKey: "preferred",
            },
            excludeCredentials,
            attestationType: "none",
        };

        const passkeyOptions = await generateRegistrationOptions(options);

        // Cache the challenge in Redis for 5 minutes, keyed to the user ID
        await redis.setex(`hub:passkey:challenge:${userId}`, 300, passkeyOptions.challenge);

        res.json(passkeyOptions);
    } catch (error) {
        console.error("Passkey Generate Registration Options Error:", error);
        next(error);
    }
};

export const verifyRegistration = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const userId = req.user?.sub;
        if (!userId) {
            res.status(401).json({ error: "Unauthorized" });
            return;
        }

        const body = req.body; // The response from navigator.credentials.create()

        // 1. Retrieve the expected challenge from Redis
        const expectedChallenge = await redis.get(`hub:passkey:challenge:${userId}`);
        if (!expectedChallenge) {
            res.status(400).json({ error: "Registration challenge expired or missing" });
            return;
        }

        // 2. Clear it from Redis so it can't be reused
        await redis.del(`hub:passkey:challenge:${userId}`);

        // 3. Verify the response
        let verification;
        try {
            verification = await verifyRegistrationResponse({
                response: body,
                expectedChallenge,
                expectedOrigin: origin,
                expectedRPID: rpID,
                requireUserVerification: true,
            });
        } catch (err: any) {
            console.error(err);
            res.status(400).json({ error: err.message });
            return;
        }

        const { verified, registrationInfo } = verification;

        if (!verified || !registrationInfo) {
            res.status(400).json({ error: "Registration verification failed" });
            return;
        }

        // 4. Save the credential correctly.
        // We will store the base64url of both credentialId and credentialPublicKey, colon-separated
        const { credential } = registrationInfo;

        // Using simplewebauthn helpers to convert to string
        const credentialIdStr = credential.id;
        const publicKeyStr = isoBase64URL.fromBuffer(credential.publicKey);

        const secret = `${credentialIdStr}:${publicKeyStr}:${credential.counter}`;

        await prisma.mfaMethod.create({
            data: {
                userId,
                type: "webauthn",
                secret: secret,
                enabled: true, // Passkeys are enabled immediately
            }
        });

        res.json({ verified: true, message: "Passkey registered successfully" });
    } catch (error) {
        next(error);
    }
};

// --- AUTHENTICATION FLOW (LOGIN) ---

const challengeKey = (subject: string) => `hub:passkey:auth:challenge:${subject}`;

/**
 * Resolves who is signing in with a passkey:
 *   - with an mfa_token: the user who just passed the password step (passkey as second factor)
 *   - with an email: passwordless passkey sign-in
 * Applies the tenant's allow-passkeys policy and client_id tenant match.
 */
const resolvePasskeyUser = async (req: Request): Promise<
    | { ok: true; user: any; ctx: MfaContext | null; clientId?: string; subject: string }
    | { ok: false; status: number; error: string }
> => {
    const mfaToken = mfaTokenFrom(req);
    let ctx: MfaContext | null = null;
    let user: any = null;
    let clientId: string | undefined = typeof req.body?.client_id === "string" ? req.body.client_id : undefined;

    if (mfaToken) {
        try {
            ctx = await readMfaToken(mfaToken);
        } catch {
            return { ok: false, status: 401, error: "Invalid or expired MFA token" };
        }
        if (!ctx.methods.includes("passkey")) {
            return { ok: false, status: 400, error: "Passkeys are not available for this sign-in" };
        }
        clientId = ctx.clientId;
        user = await prisma.user.findUnique({
            where: { id: ctx.userId },
            include: { mfaMethods: { where: { type: "webauthn", enabled: true } } },
        });
    } else {
        const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
        if (!email) return { ok: false, status: 400, error: "Email is required" };
        user = await prisma.user.findUnique({
            where: { email },
            include: { mfaMethods: { where: { type: "webauthn", enabled: true } } },
        });
    }

    // Same answer for unknown users and users without passkeys, so this endpoint
    // cannot be used to find out which emails have accounts.
    const noPasskey = { ok: false as const, status: 400, error: "No passkey is set up for this account" };
    if (!user || user.mfaMethods.length === 0) return noPasskey;

    if (clientId) {
        const tenant = await prisma.tenant.findUnique({ where: { clientId } });
        if (!tenant) return { ok: false, status: 400, error: "Unknown client_id" };
        if (user.tenantId !== tenant.id) return noPasskey;
    }
    const tenant = await loadTenantForPolicy(clientId, user.tenantId);
    if (!policyOf(tenant).allowPasskeys) {
        return { ok: false, status: 403, error: "Passkeys are turned off for this app" };
    }

    return { ok: true, user, ctx, clientId, subject: ctx ? `mfa:${ctx.jti}` : `user:${user.id}` };
};

export const getAuthOptions = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const resolved = await resolvePasskeyUser(req);
        if (!resolved.ok) {
            res.status(resolved.status).json({ error: resolved.error });
            return;
        }

        const allowCredentials = resolved.user.mfaMethods.map((mfa: any) => ({
            id: mfa.secret.split(":")[0],
            type: "public-key" as const,
        }));

        const options: GenerateAuthenticationOptionsOpts = {
            rpID,
            allowCredentials,
            userVerification: "preferred",
        };

        const passkeyAuthOptions = await generateAuthenticationOptions(options);
        await redis.setex(challengeKey(resolved.subject), 300, passkeyAuthOptions.challenge);

        res.json(passkeyAuthOptions);
    } catch (error) {
        next(error);
    }
};

export const verifyAuth = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const { response } = req.body;
        if (!response) {
            res.status(400).json({ error: "Passkey response is required" });
            return;
        }

        const resolved = await resolvePasskeyUser(req);
        if (!resolved.ok) {
            res.status(resolved.status).json({ error: resolved.error });
            return;
        }
        const { user, ctx, clientId, subject } = resolved;

        const expectedChallenge = await redis.get(challengeKey(subject));
        if (!expectedChallenge) {
            res.status(400).json({ error: "Authentication challenge expired or missing" });
            return;
        }
        // Delete before verifying so a challenge can never be replayed.
        await redis.del(challengeKey(subject));

        const credentialIdStr = response.id;
        const mfa = user.mfaMethods.find((m: any) => m.secret.startsWith(`${credentialIdStr}:`));
        if (!mfa) {
            res.status(400).json({ error: "Passkey not found for user" });
            return;
        }

        const [, publicKeyStr, counterStr] = mfa.secret.split(":");

        let verification;
        try {
            verification = await verifyAuthenticationResponse({
                response,
                expectedChallenge,
                expectedOrigin: origin,
                expectedRPID: rpID,
                credential: {
                    id: credentialIdStr,
                    publicKey: isoBase64URL.toBuffer(publicKeyStr),
                    counter: parseInt(counterStr, 10),
                },
                requireUserVerification: true,
            });
        } catch (err: any) {
            res.status(400).json({ error: err.message });
            return;
        }

        const { verified, authenticationInfo } = verification;
        if (!verified || !authenticationInfo) {
            res.status(401).json({ error: "Authentication verification failed" });
            return;
        }

        // Update the counter in DB to prevent cloning attacks
        await prisma.mfaMethod.update({
            where: { id: mfa.id },
            data: { secret: `${credentialIdStr}:${publicKeyStr}:${authenticationInfo.newCounter}` },
        });

        if (ctx && !(await consumeMfaToken(ctx))) {
            res.status(401).json({ error: "Invalid or expired MFA token" });
            return;
        }

        // A passkey is itself multi-factor (device + biometric/PIN), so passwordless
        // passkey sign-in needs no further step.
        const body = await issueLoginSession(req, res, user, {
            clientId,
            riskScore: ctx?.riskScore,
            method: "passkey",
            factors: ctx ? ["password", "passkey"] : ["passkey"],
        });
        res.json({ ...body, message: "Passkey login successful" });
    } catch (error) {
        next(error);
    }
};
