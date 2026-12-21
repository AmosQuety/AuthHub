import { generateSecret, generateSync, verifySync } from "otplib";

// ---------------------------------------------------------------------------
// TOTP (RFC 6238) helpers on the otplib v13 functional API.
//
// otplib v13 removed the old `authenticator` object, and its `verify()` now
// returns a Promise. Code that called `authenticator.verify()` synchronously
// treated that Promise as "true", so every code was accepted. Keep all TOTP
// checks going through `verifyTotpCode()` below, which returns a real boolean.
// ---------------------------------------------------------------------------

/** One 30-second step either side, for clock drift on the user's phone. */
const EPOCH_TOLERANCE_SECONDS = 30;

export const generateTotpSecret = (): string => generateSecret();

/** The current code for a secret. Used by tests and tooling. */
export const generateTotpCode = (secret: string): string => generateSync({ secret });

export const verifyTotpCode = (secret: string, code: unknown): boolean => {
  if (typeof code !== "string" && typeof code !== "number") return false;
  const token = String(code).replace(/\s+/g, "");
  if (!/^\d{6}$/.test(token)) return false;
  try {
    return verifySync({ secret, token, epochTolerance: EPOCH_TOLERANCE_SECONDS }).valid === true;
  } catch {
    return false;
  }
};

export const totpKeyUri = (secret: string, accountName: string, issuer: string): string =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(accountName)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}`;
