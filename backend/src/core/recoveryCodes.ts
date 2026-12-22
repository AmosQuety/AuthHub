import crypto from "crypto";
import prisma from "../db/client.js";

// ---------------------------------------------------------------------------
// One-time recovery codes for users who lose their authenticator app or
// passkey. Each code is stored as an MfaMethod row (type "recovery_code")
// holding only a SHA-256 hash, and the row is deleted when the code is used.
// Codes carry 50 bits of randomness and the challenge endpoint is rate
// limited, so a fast hash is enough.
// ---------------------------------------------------------------------------

export const RECOVERY_CODE_TYPE = "recovery_code";
export const RECOVERY_CODE_COUNT = 10;

// No 0/O, 1/I/L, so codes are easy to read back from paper.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const normalize = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");
const hashCode = (code: string) => crypto.createHash("sha256").update(normalize(code)).digest("hex");

function randomCode(): string {
  let out = "";
  for (let i = 0; i < 10; i++) out += ALPHABET[crypto.randomInt(0, ALPHABET.length)];
  return `${out.slice(0, 5)}-${out.slice(5)}`;
}

/** Replaces any existing recovery codes with a fresh set and returns them in plain text (shown once). */
export async function issueRecoveryCodes(userId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, randomCode);
  await prisma.$transaction([
    prisma.mfaMethod.deleteMany({ where: { userId, type: RECOVERY_CODE_TYPE } }),
    prisma.mfaMethod.createMany({
      data: codes.map((c) => ({ userId, type: RECOVERY_CODE_TYPE, secret: hashCode(c), enabled: true })),
    }),
  ]);
  return codes;
}

export async function countRecoveryCodes(userId: string): Promise<number> {
  return prisma.mfaMethod.count({ where: { userId, type: RECOVERY_CODE_TYPE, enabled: true } });
}

export async function deleteRecoveryCodes(userId: string): Promise<void> {
  await prisma.mfaMethod.deleteMany({ where: { userId, type: RECOVERY_CODE_TYPE } });
}

/**
 * Checks a recovery code and, if it matches, deletes it so it cannot be used
 * again. The delete is conditional, so two requests racing with the same code
 * cannot both succeed.
 */
export async function consumeRecoveryCode(userId: string, code: unknown): Promise<boolean> {
  if (typeof code !== "string" || normalize(code).length !== 10) return false;
  const { count } = await prisma.mfaMethod.deleteMany({
    where: { userId, type: RECOVERY_CODE_TYPE, enabled: true, secret: hashCode(code) },
  });
  return count === 1;
}
