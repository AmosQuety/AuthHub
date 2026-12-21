import { Request, Response, NextFunction } from "express";
import prisma from "../../db/client.js";
import { getPublicJwks } from "../../core/crypto.js";

const OIDC_CACHE = "public, max-age=3600, stale-while-revalidate=86400";

export const getJwks = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    // Current key plus any previous keys still inside the rotation window.
    // Each key carries its kid (RFC 7638 thumbprint). Wrapped per RFC 7517.
    const keys = await getPublicJwks();
    res.set("Cache-Control", OIDC_CACHE);
    res.set("Vary", "Accept-Encoding");
    res.json({ keys });
  } catch (error) {
    next(error);
  }
};

export const getOpenIdConfiguration = (req: Request, res: Response): void => {
  const baseUrl = process.env.BASE_URL || "http://localhost:3000"; // Assuming BASE_URL is set or defaults to localhost

  // Minimal OIDC metadata
  const config = {
    issuer: baseUrl,
    authorization_endpoint: `${baseUrl}/api/v1/oauth/authorize`,
    token_endpoint: `${baseUrl}/api/v1/oauth/token`,
    userinfo_endpoint: `${baseUrl}/api/v1/oidc/userinfo`,
    jwks_uri: `${baseUrl}/api/v1/oidc/.well-known/jwks.json`,
    response_types_supported: ["code", "token", "id_token"],
    subject_types_supported: ["public"],
    id_token_signing_alg_values_supported: ["RS256"],
    scopes_supported: ["openid", "profile", "email"],
    // "none" is for public clients using PKCE.
    token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"],
    claims_supported: ["sub", "iss", "email", "email_verified"],
  };

  res.set("Cache-Control", OIDC_CACHE);
  res.set("Vary", "Accept-Encoding");
  res.json(config);
};

export const userinfo = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const userId = req.user?.sub;
    if (!userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, emailVerified: true },
    });

    if (!user) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    res.json({
      sub: user.id,
      email: user.email,
      email_verified: user.emailVerified,
    });
  } catch (error) {
    next(error);
  }
};
