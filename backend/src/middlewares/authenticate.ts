import { Request, Response, NextFunction } from "express";
import { verifyToken } from "../core/crypto.js";

export const authenticate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith("Bearer ")) {
      res.status(401).json({ error: "Unauthorized: Missing or invalid token" });
      return;
    }

    const token = authHeader.split(" ")[1];
    const payload = await verifyToken(token);

    if (!payload.sub) {
      res.status(401).json({ error: "Unauthorized: Invalid token payload" });
      return;
    }

    // Only access tokens may be used as Bearer tokens. A refresh token belongs
    // in its cookie, and an mfa_pending token only proves the first factor:
    // accepting it here would let a password alone skip MFA.
    if (payload.type === "refresh" || payload.type === "mfa_pending") {
      res.status(401).json({ error: "Unauthorized: Wrong token type" });
      return;
    }

    req.user = {
      sub: payload.sub,
      sid: payload.sid as string,
      roles: (payload.roles as string[]) || []
    };
    next();
  } catch (error) {
    console.error("[AUTH ERROR] Token verification failed:", error);
    res.status(401).json({ error: "Unauthorized: Invalid token" });
  }
};
