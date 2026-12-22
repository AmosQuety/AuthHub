import { Request, Response, NextFunction } from "express";
import prisma from "../../db/client.js";
import { generateTokens, hashPassword } from "../../core/crypto.js";
import { loadTenantForPolicy, policyOf, secondFactorsNeeded, mfaRequiredResponse } from "../mfa/stepUp.js";
import crypto from "crypto";
import { createLinkTicket, redeemLinkTicket, issueSocialState, consumeSocialState, type SocialProvider } from "./socialState.js";

/** Creates a URL-safe slug from a string: "My App" → "my-app" */
function slugify(str: string): string {
  return str.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "");
}

const FRONTEND_URL = process.env.CLIENT_URL || process.env.FRONTEND_URL || "http://localhost:3001";
// No trailing slash, so a BASE_URL set as "https://host/" does not give "//api".
const BASE_URL = (process.env.BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
const GOOGLE_CALLBACK_URL = process.env.GOOGLE_CALLBACK_URL || `${BASE_URL}/api/v1/auth/google/callback`;
const GITHUB_CALLBACK_URL = process.env.GITHUB_CALLBACK_URL || `${BASE_URL}/api/v1/auth/github/callback`;

// --- GOOGLE OAUTH ---

const PROVIDER_ENV: Record<SocialProvider, string> = { google: "GOOGLE_CLIENT_ID", github: "GITHUB_CLIENT_ID" };

/**
 * Starts a provider round trip. Sign-in takes an optional tenant `client_id`.
 * Linking takes a one-time `link_ticket` from POST /auth/:provider/link; a
 * user id in the query string is ignored, since anyone could put one there.
 */
const startSocial = async (req: Request, res: Response, provider: SocialProvider): Promise<string | null> => {
    const { client_id, link_ticket } = req.query;
    if (link_ticket !== undefined) {
        const linkUserId = await redeemLinkTicket(provider, link_ticket);
        if (!linkUserId) {
            res.redirect(`${FRONTEND_URL}/dashboard?error=link_expired`);
            return null;
        }
        return issueSocialState(res, { provider, mode: "link", linkUserId });
    }
    return issueSocialState(res, {
        provider,
        mode: "login",
        clientId: typeof client_id === "string" && client_id ? client_id : undefined,
    });
};

/** POST /auth/:provider/link (signed in): returns the address that starts linking this provider. */
export const startProviderLink = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const provider = req.params.provider as SocialProvider;
        if (provider !== "google" && provider !== "github") {
            res.status(404).json({ error: "Unknown provider" });
            return;
        }
        if (!process.env[PROVIDER_ENV[provider]]) {
            res.status(500).json({ error: `${provider === "google" ? "Google" : "GitHub"} OAuth not configured` });
            return;
        }
        const userId = req.user?.sub;
        if (!userId) {
            res.status(401).json({ error: "Unauthorized" });
            return;
        }
        const ticket = await createLinkTicket(provider, userId);
        res.json({ url: `${BASE_URL}/api/v1/auth/${provider}?link_ticket=${encodeURIComponent(ticket)}` });
    } catch (error) {
        next(error);
    }
};

export const googleLogin = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const clientId = process.env.GOOGLE_CLIENT_ID;
        if (!clientId) {
            res.status(500).json({ error: "Google OAuth not configured" });
            return;
        }

        const state = await startSocial(req, res, "google");
        if (!state) return;

        const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
        url.search = new URLSearchParams({
            client_id: clientId,
            redirect_uri: GOOGLE_CALLBACK_URL,
            response_type: "code",
            scope: "profile email",
            state,
        }).toString();
        res.redirect(url.toString());
    } catch (error) {
        next(error);
    }
};

export const googleCallback = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const { code } = req.query;
        // Check the state before anything else, and spend it even if the code is missing.
        const socialState = await consumeSocialState(req, res, "google");
        if (!socialState) {
            res.redirect(`${FRONTEND_URL}/login?error=invalid_state`);
            return;
        }
        if (!code) {
            res.redirect(`${FRONTEND_URL}/login?error=missing_code`);
            return;
        }

        const clientId = process.env.GOOGLE_CLIENT_ID;
        const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
        const redirectUri = GOOGLE_CALLBACK_URL;

        // 1. Exchange Auth Code for Tokens
        const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                code: String(code),
                client_id: clientId!,
                client_secret: clientSecret!,
                redirect_uri: redirectUri,
                grant_type: "authorization_code",
            }),
        });

        const tokenData = await tokenResponse.json();
        if (!tokenResponse.ok) throw new Error(tokenData.error_description || "Failed to fetch Google token");

        // 2. Fetch User Profile
        const profileResponse = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
            headers: { Authorization: `Bearer ${tokenData.access_token}` },
        });

        const profileData = await profileResponse.json();
        if (!profileResponse.ok) throw new Error("Failed to fetch Google profile");

        // 3. Upsert User & AuthProvider in DB
        const { id: rawGoogleId, email, verified_email, name: googleName, picture: profilePicture } = profileData;
        const googleId = String(rawGoogleId);
        if (!email) throw new Error("No email found associated with Google account");
        // An unverified Google address could belong to someone else's AuthHub account.
        if (verified_email !== true) {
            res.redirect(`${FRONTEND_URL}/login?error=unverified_email`);
            return;
        }
        const normalizedEmail = String(email).toLowerCase();

        let tenantId: string | null = null;
        const mode = socialState.mode;
        const linkingUserId = socialState.linkUserId ?? null;
        if (socialState.clientId) {
            const tenant = await prisma.tenant.findUnique({ where: { clientId: socialState.clientId }, select: { id: true } });
            if (tenant) tenantId = tenant.id;
        }

        // --- LINKING MODE LOGIC ---
        if (mode === "link" && linkingUserId) {
            const existingLink = await prisma.authProvider.findUnique({
                where: { provider_providerId: { provider: "google", providerId: googleId } }
            });

            if (existingLink && existingLink.userId !== linkingUserId) {
                res.redirect(`${FRONTEND_URL}/dashboard?error=provider_already_linked_elsewhere`);
                return;
            }

            await prisma.authProvider.upsert({
                where: { provider_providerId: { provider: "google", providerId: googleId } },
                update: { providerEmail: normalizedEmail },
                create: {
                    userId: linkingUserId,
                    provider: "google",
                    providerId: googleId,
                    providerEmail: normalizedEmail,
                },
            });

            res.redirect(`${FRONTEND_URL}/dashboard?success=account_linked`);
            return;
        }

        // If a tenantId was resolved from the OAuth state (client_id), prefer
        // looking up the user inside that tenant. This ensures tenant-scoped
        // apps find only users that belong to the tenant.
        let user;
        if (tenantId) {
            user = await prisma.user.findFirst({ where: { email: normalizedEmail, tenantId } });
        } else {
            user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
        }

        // AUTO-TENANT: If we need to create a fresh account and no tenantId is resolved,
        // create a new tenant + user in a single transaction and set the tenant owner
        // to the newly-created user. This ensures the tenant has an owner recorded.
        if (!tenantId && !user) {
            const tenantName = `${googleName || normalizedEmail.split('@')[0]}'s Workspace`;
            const clientIdSeed = `${slugify(tenantName)}_${crypto.randomBytes(4).toString('hex')}`;

            const result = await prisma.$transaction(async (tx) => {
                const newTenant = await tx.tenant.create({
                    data: { name: tenantName, clientId: clientIdSeed }
                });

                const newUser = await tx.user.create({
                    data: {
                        email: normalizedEmail,
                        emailVerified: verified_email,
                        name: googleName || null,
                        profilePictureUrl: profilePicture || null,
                        tenantId: newTenant.id,
                    }
                });

                await tx.tenant.update({ where: { id: newTenant.id }, data: { ownerId: newUser.id } });

                return { newTenant, newUser };
            });

            tenantId = result.newTenant.id;
            user = result.newUser;
        }

        if (!user) {
            // If we are in 'login' mode, do NOT auto-create. Redirect with error.
            if (mode === "login") {
                res.redirect(`${FRONTEND_URL}/login?error=account_not_found`);
                return;
            }

            user = await prisma.user.create({
                data: {
                    email: normalizedEmail,
                    emailVerified: verified_email,
                    name: googleName || null,
                    profilePictureUrl: profilePicture || null,
                    ...(tenantId ? { tenantId } : {}),
                },
            });
        } else {
            // Update existing user with profile picture and name/emailVerified if missing
            const updateData: any = {};
            if (!user.profilePictureUrl && profilePicture) updateData.profilePictureUrl = profilePicture;
            if (!user.name && googleName) updateData.name = googleName;
            if (!user.emailVerified && verified_email) updateData.emailVerified = verified_email;

            if (Object.keys(updateData).length > 0) {
                user = await prisma.user.update({ where: { id: user.id }, data: updateData });
            }
        }

        // Upsert AuthProvider link
        await prisma.authProvider.upsert({
            where: { provider_providerId: { provider: "google", providerId: googleId } },
            update: { providerEmail: normalizedEmail },
            create: {
                userId: user.id,
                provider: "google",
                providerId: googleId,
                providerEmail: normalizedEmail,
            },
        });

        // Check for MFA
        // Second factor: the user's own methods and their tenant's require-MFA policy
        const mfaTenant = await loadTenantForPolicy(undefined, user.tenantId);
        const factors = await secondFactorsNeeded(user.id, policyOf(mfaTenant), 0);

        if (factors) {
            const challenge = await mfaRequiredResponse(user.id, factors, {});
            const params = new URLSearchParams({ mfa_token: challenge.mfa_token, methods: factors.join(",") });
            if (challenge.emailCodeSent) params.set("email_code_sent", "1");
            res.redirect(`${FRONTEND_URL}/mfa-challenge?${params.toString()}`);
            return;
        }

        // Check if profile is complete (name + phone + ToS + Privacy acceptance)
        const isProfileComplete = Boolean(user.name && user.phoneNumber && user.tosAcceptedAt && (user as any).privacyAcceptedAt);

        // 4. Create Session & Tokens
        const sessionId = crypto.randomUUID();

        const entitlements = await prisma.entitlement.findMany({
            where: { userId: user.id, status: "active" },
            select: { planId: true },
        });
        const entitlementScopes = entitlements.map(e => `plan:${e.planId}`);

        const { accessToken, refreshToken } = await generateTokens(user.id, sessionId, ["openid", "profile", "email"], user.roles, undefined, undefined, entitlementScopes);
        const refreshTokenHash = await hashPassword(refreshToken);

        const session = await prisma.session.create({
            data: {
                id: sessionId,
                userId: user.id,
                refreshTokenHash,
                expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // 7 days
                deviceInfo: req.headers["user-agent"] || "unknown",
                ipAddress: req.ip || "unknown",
            },
        });

        // 5. Send Cookies & Redirect to App
        res.cookie("refreshToken", refreshToken, {
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite: "strict",
            maxAge: 7 * 24 * 60 * 60 * 1000,
        });

        // Set short-lived cookie for access token handover (secure, but readable by JS)
        res.cookie("accessToken", accessToken, {
            httpOnly: false, // Must be false so frontend JS can read it
            secure: process.env.NODE_ENV === "production",
            sameSite: "lax",
            maxAge: 5 * 60 * 1000, // 5 minutes
        });

        // If profile is incomplete, redirect to completion page instead of dashboard
        // Include a short-lived access token in the redirect URL so cross-domain
        // frontends can consume it (short-lived handover). Token is URL-encoded.
        if (!isProfileComplete) {
            res.redirect(`${FRONTEND_URL}/auth/complete-profile?access_token=${encodeURIComponent(accessToken)}`);
        } else {
            res.redirect(`${FRONTEND_URL}/login/success?access_token=${encodeURIComponent(accessToken)}`);
        }
    } catch (error) {
        console.error("Google OAuth Error:", error);
        res.redirect(`${FRONTEND_URL}/login?error=oauth_failed`);
    }
};

// --- GITHUB OAUTH ---

export const githubLogin = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const clientId = process.env.GITHUB_CLIENT_ID;
        if (!clientId) {
            res.status(500).json({ error: "GitHub OAuth not configured" });
            return;
        }

        const state = await startSocial(req, res, "github");
        if (!state) return;

        const url = new URL("https://github.com/login/oauth/authorize");
        url.search = new URLSearchParams({
            client_id: clientId,
            redirect_uri: GITHUB_CALLBACK_URL,
            scope: "user:email",
            state,
        }).toString();
        res.redirect(url.toString());
    } catch (error) {
        next(error);
    }
};

export const githubCallback = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const { code } = req.query;
        // Check the state before anything else, and spend it even if the code is missing.
        const socialState = await consumeSocialState(req, res, "github");
        if (!socialState) {
            res.redirect(`${FRONTEND_URL}/login?error=invalid_state`);
            return;
        }
        if (!code) {
            res.redirect(`${FRONTEND_URL}/login?error=missing_code`);
            return;
        }

        const clientId = process.env.GITHUB_CLIENT_ID;
        const clientSecret = process.env.GITHUB_CLIENT_SECRET;
        const redirectUri = GITHUB_CALLBACK_URL;

        // 1. Exchange Auth Code for tokens
        const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Accept: "application/json",
            },
            body: JSON.stringify({
                client_id: clientId,
                client_secret: clientSecret,
                code,
                redirect_uri: redirectUri
            }),
        });

        const tokenData = await tokenResponse.json();
        if (!tokenResponse.ok || tokenData.error) {
            console.error("GitHub Exchange Failed:", {
                status: tokenResponse.status,
                error: tokenData.error,
                description: tokenData.error_description,
                uri: redirectUri
            });
            throw new Error(tokenData.error_description || "Failed to fetch GitHub token");
        }

        // 2. Fetch User Profile
        const profileResponse = await fetch("https://api.github.com/user", {
            headers: {
                Authorization: `Bearer ${tokenData.access_token}`,
                Accept: "application/vnd.github.v3+json",
            },
        });

        const profileData = await profileResponse.json();
        if (!profileResponse.ok) throw new Error("Failed to fetch GitHub profile");

        // Use only an email address GitHub has verified, since it decides which
        // AuthHub account this sign-in opens. The profile's public email does
        // not say whether it is verified, so always read the email list.
        const emailResponse = await fetch("https://api.github.com/user/emails", {
            headers: {
                Authorization: `Bearer ${tokenData.access_token}`,
                Accept: "application/vnd.github.v3+json",
            },
        });
        const emails = emailResponse.ok ? await emailResponse.json() : [];
        const verified = Array.isArray(emails) ? emails.filter((e: any) => e?.verified && e?.email) : [];
        const email: string | undefined = (verified.find((e: any) => e.primary) ?? verified[0])?.email;
        if (!email) {
            res.redirect(`${FRONTEND_URL}/login?error=unverified_email`);
            return;
        }

        if (!email) throw new Error("No email found associated with GitHub account");

        const normalizedEmail = String(email).toLowerCase();

    const { id: rawGithubId, name: githubName, avatar_url: profilePicture } = profileData;
        const githubId = String(rawGithubId);

        let tenantId: string | null = null;
        const mode = socialState.mode;
        const linkingUserId = socialState.linkUserId ?? null;
        if (socialState.clientId) {
            const tenant = await prisma.tenant.findUnique({ where: { clientId: socialState.clientId }, select: { id: true } });
            if (tenant) tenantId = tenant.id;
        }

        // --- LINKING MODE LOGIC ---
        if (mode === "link" && linkingUserId) {
            const existingLink = await prisma.authProvider.findUnique({
                where: { provider_providerId: { provider: "github", providerId: githubId } }
            });

            if (existingLink && existingLink.userId !== linkingUserId) {
                res.redirect(`${FRONTEND_URL}/dashboard?error=provider_already_linked_elsewhere`);
                return;
            }

            await prisma.authProvider.upsert({
                where: { provider_providerId: { provider: "github", providerId: githubId } },
                update: { providerEmail: email },
                create: {
                    userId: linkingUserId,
                    provider: "github",
                    providerId: githubId,
                    providerEmail: email,
                },
            });

            res.redirect(`${FRONTEND_URL}/dashboard?success=account_linked`);
            return;
        }

        // If a tenantId was resolved from the OAuth state (client_id), prefer
        // looking up the user inside that tenant so tenant-scoped logins work.
        let user;
        if (tenantId) {
            user = await prisma.user.findFirst({ where: { email: normalizedEmail, tenantId } });
        } else {
            user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
        }

        // AUTO-TENANT: If we need to create a fresh account and no tenantId is resolved,
        // create a new tenant + user in a single transaction and set the tenant owner
        // to the newly-created user. This ensures the tenant has an owner recorded.
        if (!tenantId && !user) {
            const tenantName = `${githubName || normalizedEmail.split('@')[0]}'s Workspace`;
            const clientIdSeed = `${slugify(tenantName)}_${crypto.randomBytes(4).toString('hex')}`;

            const result = await prisma.$transaction(async (tx) => {
                const newTenant = await tx.tenant.create({
                    data: { name: tenantName, clientId: clientIdSeed }
                });

                const newUser = await tx.user.create({
                    data: {
                        email: normalizedEmail,
                        emailVerified: true,
                        name: githubName || null,
                        profilePictureUrl: profilePicture || null,
                        tenantId: newTenant.id,
                    }
                });

                await tx.tenant.update({ where: { id: newTenant.id }, data: { ownerId: newUser.id } });

                return { newTenant, newUser };
            });

            tenantId = result.newTenant.id;
            user = result.newUser;
        }

        if (!user) {
            // If we are in 'login' mode, do NOT auto-create. Redirect with error.
            if (mode === "login") {
                res.redirect(`${FRONTEND_URL}/login?error=account_not_found`);
                return;
            }

            user = await prisma.user.create({
                data: {
                    email: normalizedEmail,
                    emailVerified: true, // GitHub verified it
                    name: githubName || null,
                    profilePictureUrl: profilePicture || null,
                    ...(tenantId ? { tenantId } : {}),
                },
            });
        } else {
            // Update existing user with profile picture and name/emailVerified if missing
            const updateData: any = {};
            if (!user.profilePictureUrl && profilePicture) updateData.profilePictureUrl = profilePicture;
            if (!user.name && githubName) updateData.name = githubName;
            if (!user.emailVerified) updateData.emailVerified = true; // GitHub verified email source

            if (Object.keys(updateData).length > 0) {
                user = await prisma.user.update({ where: { id: user.id }, data: updateData });
            }
        }

        await prisma.authProvider.upsert({
            where: { provider_providerId: { provider: "github", providerId: githubId } },
            update: { providerEmail: normalizedEmail },
            create: {
                userId: user.id,
                provider: "github",
                providerId: githubId,
                providerEmail: normalizedEmail,
            },
        });



        // Check for MFA
        // Second factor: the user's own methods and their tenant's require-MFA policy
        const mfaTenant = await loadTenantForPolicy(undefined, user.tenantId);
        const factors = await secondFactorsNeeded(user.id, policyOf(mfaTenant), 0);

        if (factors) {
            const challenge = await mfaRequiredResponse(user.id, factors, {});
            const params = new URLSearchParams({ mfa_token: challenge.mfa_token, methods: factors.join(",") });
            if (challenge.emailCodeSent) params.set("email_code_sent", "1");
            res.redirect(`${FRONTEND_URL}/mfa-challenge?${params.toString()}`);
            return;
        }

        // Check if profile is complete (name + phone + ToS + Privacy acceptance)
        const isProfileComplete = Boolean(user.name && user.phoneNumber && user.tosAcceptedAt && (user as any).privacyAcceptedAt);

        // 4. Create Session
        const sessionId = crypto.randomUUID();

        const entitlements = await prisma.entitlement.findMany({
            where: { userId: user.id, status: "active" },
            select: { planId: true },
        });
        const entitlementScopes = entitlements.map(e => `plan:${e.planId}`);

        // Safety: Ensure roles is a clean array of strings
        const userRoles = Array.isArray(user.roles) ? [...user.roles] : ["USER"];
        
        console.log(`[GITHUB SUCCESS] Resolving session for ${user.email} with roles:`, userRoles);

        const { accessToken, refreshToken } = await generateTokens(user.id, sessionId, ["openid", "profile", "email"], userRoles, user.name, undefined, entitlementScopes);
        const refreshTokenHash = await hashPassword(refreshToken);

        const session = await prisma.session.create({
            data: {
                id: sessionId,
                userId: user.id,
                refreshTokenHash,
                expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
                deviceInfo: req.headers["user-agent"] || "unknown",
                ipAddress: req.ip || "unknown",
            },
        });

        // 5. Send Cookies & Redirect
        res.cookie("refreshToken", refreshToken, {
            httpOnly: true,
            path: "/",
            secure: process.env.NODE_ENV === "production",
            sameSite: "lax",
            maxAge: 7 * 24 * 60 * 60 * 1000,
        });

        // Set short-lived cookie for access token handover
        res.cookie("accessToken", accessToken, {
            httpOnly: false,
            path: "/",
            secure: process.env.NODE_ENV === "production",
            sameSite: "lax",
            maxAge: 5 * 60 * 1000,
        });

        // If profile is incomplete, redirect to completion page instead of dashboard
        // Include a short-lived access token in the redirect URL so cross-domain
        // frontends can consume it (short-lived handover). Token is URL-encoded.
        if (!isProfileComplete) {
            res.redirect(`${FRONTEND_URL}/auth/complete-profile?access_token=${encodeURIComponent(accessToken)}`);
        } else {
            res.redirect(`${FRONTEND_URL}/login/success?access_token=${encodeURIComponent(accessToken)}`);
        }
    } catch (error) {
        console.error("GitHub OAuth Error:", error);
        res.redirect(`${FRONTEND_URL}/login?error=oauth_failed`);
    }
};
