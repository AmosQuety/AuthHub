import { Router } from "express";
import { enrollTotp, verifyTotp, challengeTotp, sendEmailChallenge, challengeEmail } from "./controller.js";
import { authenticate } from "../../middlewares/authenticate.js";
import { mfaChallengeLimiter, mfaEmailSendLimiter } from "../../middlewares/rateLimiter.js";

const router = Router();

// MFA configuration is protected by standard access tokens
router.post("/totp/enroll", authenticate, enrollTotp);
router.post("/totp/verify", authenticate, verifyTotp);

// Challenge endpoints are used *during* login, so they are public (but require the mfa_token)
router.post("/totp/challenge", mfaChallengeLimiter, challengeTotp);
router.post("/email/send", mfaEmailSendLimiter, sendEmailChallenge);
router.post("/email/challenge", mfaChallengeLimiter, challengeEmail);

export default router;
