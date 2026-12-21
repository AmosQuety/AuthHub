import { Router } from "express";
import {
    getRegistrationOptions,
    verifyRegistration,
    getAuthOptions,
    verifyAuth,
} from "./controller.js";
import { authenticate } from "../../middlewares/authenticate.js";
import { mfaChallengeLimiter } from "../../middlewares/rateLimiter.js";

const router = Router();

// --- Registration ---
// You must be logged in with a password or OAuth first to associate a new hardware passkey to your account
router.post("/register/options", authenticate, getRegistrationOptions);
router.post("/register/verify", authenticate, verifyRegistration);

// --- Authentication ---
// Public. Send { email } for passwordless sign-in, or { mfa_token } to use a
// passkey as the second step after a password or social sign-in.
router.post("/auth/options", getAuthOptions);
router.post("/auth/verify", mfaChallengeLimiter, verifyAuth);

export default router;
