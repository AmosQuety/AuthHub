import { startAuthentication, browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { api } from "./api";

/**
 * Who is signing in with a passkey:
 *   - { email, client_id? } for passwordless sign-in from the sign-in page
 *   - { mfa_token } to use a passkey as the second step after a password or
 *     social sign-in
 */
export type PasskeySubject = { email: string; client_id?: string } | { mfa_token: string };

export const passkeysSupported = (): boolean => {
  try {
    return browserSupportsWebAuthn();
  } catch {
    return false;
  }
};

/** Runs the WebAuthn ceremony and returns the same body as a password sign-in. */
export async function signInWithPasskey(subject: PasskeySubject) {
  if (!passkeysSupported()) {
    throw new Error("This browser does not support passkeys.");
  }
  const options = await api.post("/auth/passkey/auth/options", subject, { skipAuthRefresh: true });
  let response;
  try {
    response = await startAuthentication({ optionsJSON: options });
  } catch (err: any) {
    // The browser dialog was closed or timed out.
    throw new Error(err?.name === "NotAllowedError" ? "Passkey sign-in was cancelled." : err?.message || "Passkey sign-in failed.");
  }
  return api.post("/auth/passkey/auth/verify", { ...subject, response }, { skipAuthRefresh: true });
}
