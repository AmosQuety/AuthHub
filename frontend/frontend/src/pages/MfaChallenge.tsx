import { useEffect, useMemo, useState } from "react";
import { useNavigate, useLocation, Link } from "react-router-dom";
import { useAuthActions } from "../contexts/AuthContext";
import { api, ApiError } from "../lib/api";
import { ShieldAlert, Loader2, Fingerprint, Mail, Smartphone, KeyRound } from "lucide-react";
import { signInWithPasskey } from "../lib/passkey";

type SecondFactor = "totp" | "passkey" | "email_code" | "recovery_code";

interface ChallengeState {
  mfaToken: string | null;
  methods: SecondFactor[];
  emailCodeSent: boolean;
}

const KNOWN: SecondFactor[] = ["totp", "passkey", "email_code", "recovery_code"];

/**
 * Reads the challenge from router state (password sign-in) or from the query
 * string (social sign-in redirects here with ?mfa_token=…&methods=…).
 */
function readChallenge(state: any, search: string): ChallengeState {
  const params = new URLSearchParams(search);
  const mfaToken = state?.mfaToken ?? params.get("mfa_token");
  const rawMethods: string[] = state?.methods ?? (params.get("methods")?.split(",") ?? []);
  const methods = rawMethods.filter((m): m is SecondFactor => KNOWN.includes(m as SecondFactor));
  return {
    mfaToken: mfaToken || null,
    // Older sign-ins did not send a method list; TOTP was the only option then.
    methods: methods.length > 0 ? methods : ["totp"],
    emailCodeSent: Boolean(state?.emailCodeSent ?? params.get("email_code_sent")),
  };
}

export default function MfaChallenge() {
  const { login } = useAuthActions();
  const navigate = useNavigate();
  const location = useLocation();

  const challenge = useMemo(() => readChallenge(location.state, location.search), [location.state, location.search]);
  const { mfaToken, methods } = challenge;

  const [method, setMethod] = useState<SecondFactor>(methods[0]);
  const [code, setCode] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(challenge.emailCodeSent ? "We emailed you a 6-digit code." : "");

  useEffect(() => {
    // Without an MFA token there is nothing to verify: back to sign-in.
    if (!mfaToken) {
      navigate("/login", { replace: true });
      return;
    }
    // Keep the token out of the address bar and browser history.
    if (location.search.includes("mfa_token")) {
      navigate("/mfa-challenge", { replace: true, state: { ...challenge, from: (location.state as any)?.from } });
    }
  }, [mfaToken, navigate, location.search, challenge]);

  const finish = (data: any) => {
    login(data.accessToken, data.user);
    const isAdmin = Array.isArray(data.user?.roles) && data.user.roles.includes("ADMIN");
    // Return to where sign-in started (e.g. an OAuth authorize page).
    const from = typeof (location.state as any)?.from === "string" ? (location.state as any).from : "/dashboard";
    navigate(isAdmin ? "/admin/dashboard" : from, { replace: true });
  };

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setIsLoading(true);
    try {
      const path =
        method === "email_code" ? "/auth/mfa/email/challenge"
        : method === "recovery_code" ? "/auth/mfa/recovery/challenge"
        : "/auth/mfa/totp/challenge";
      finish(await api.post(path, { mfa_token: mfaToken, code }, { skipAuthRefresh: true }));
    } catch (err: any) {
      setError(err instanceof ApiError ? err.message : "Invalid authentication code");
      if (err instanceof ApiError && err.status === 401) {
        // The sign-in attempt has expired: start again.
        setTimeout(() => navigate("/login", { replace: true }), 1500);
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleSendEmailCode = async () => {
    setError("");
    setNotice("");
    setIsLoading(true);
    try {
      await api.post("/auth/mfa/email/send", { mfa_token: mfaToken }, { skipAuthRefresh: true });
      setNotice("We emailed you a new 6-digit code.");
    } catch (err: any) {
      setError(err instanceof ApiError ? err.message : "Could not send a code. Try again in a moment.");
    } finally {
      setIsLoading(false);
    }
  };

  const handlePasskeyAuth = async () => {
    setError("");
    setIsLoading(true);
    try {
      finish(await signInWithPasskey({ mfa_token: mfaToken! }));
    } catch (err: any) {
      setError(err instanceof ApiError ? err.message : err?.message || "Passkey sign-in did not finish");
    } finally {
      setIsLoading(false);
    }
  };

  if (!mfaToken) return null; // Avoid rendering flash before redirect

  const subtitle =
    method === "email_code"
      ? "Enter the 6-digit code we emailed you"
      : method === "totp"
        ? "Enter the code from your authenticator app"
        : method === "recovery_code"
          ? "Enter one of your saved recovery codes"
          : "Confirm it's you with your passkey";

  const isRecovery = method === "recovery_code";

  return (
    <div className="w-full max-w-md p-8 glass-card">
      <div className="text-center mb-8">
        <div className="inline-flex items-center justify-center w-12 h-12 rounded-xl bg-orange-500/20 text-orange-400 mb-4">
          <ShieldAlert className="w-6 h-6" />
        </div>
        <h1 className="text-2xl font-bold">Two-Step Verification</h1>
        <p className="text-gray-400 mt-2">{subtitle}</p>
      </div>

      {error && (
        <div className="p-3 mb-6 text-sm text-red-400 bg-red-400/10 border border-red-400/20 rounded-lg">
          {error}
        </div>
      )}
      {notice && !error && (
        <div className="p-3 mb-6 text-sm text-emerald-300 bg-emerald-400/10 border border-emerald-400/20 rounded-lg">
          {notice}
        </div>
      )}

      {method !== "passkey" && (
        <form onSubmit={handleVerifyCode} className="space-y-6">
          <div>
            <label className="input-label text-center" htmlFor="code">Authentication Code</label>
            <input
              id="code"
              type="text"
              inputMode={isRecovery ? "text" : "numeric"}
              autoComplete={isRecovery ? "off" : "one-time-code"}
              required
              className={`input-field text-center font-mono h-14 ${isRecovery ? "text-xl tracking-[0.2em] uppercase" : "text-2xl tracking-[0.5em]"}`}
              placeholder={isRecovery ? "XXXXX-XXXXX" : "000000"}
              maxLength={isRecovery ? 11 : 6}
              value={code}
              onChange={(e) =>
                setCode(isRecovery ? e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, "") : e.target.value.replace(/\D/g, ""))
              }
            />
          </div>

          <button
            type="submit"
            disabled={isLoading || (isRecovery ? code.replace(/-/g, "").length !== 10 : code.length !== 6)}
            className="btn-primary"
          >
            {isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : "Verify Code"}
          </button>

          {method === "email_code" && (
            <button type="button" onClick={handleSendEmailCode} disabled={isLoading} className="w-full text-sm text-gray-400 hover:text-white transition-colors">
              Send a new code
            </button>
          )}
        </form>
      )}

      {method === "passkey" && (
        <button type="button" onClick={handlePasskeyAuth} disabled={isLoading} className="btn-primary">
          {isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : <><Fingerprint className="w-5 h-5" /> Use your passkey</>}
        </button>
      )}

      {methods.length > 1 && (
        <div className="mt-8">
          <div className="relative">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-brand-border"></div>
            </div>
            <div className="relative flex justify-center text-sm">
              <span className="px-2 bg-brand-surface text-gray-400">Other options</span>
            </div>
          </div>

          <div className="mt-6 space-y-3">
            {methods.filter((m) => m !== method).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => { setMethod(m); setError(""); setCode(""); }}
                className="btn-secondary"
              >
                {m === "passkey" && <><Fingerprint className="w-5 h-5" /> Use a passkey instead</>}
                {m === "totp" && <><Smartphone className="w-5 h-5" /> Use your authenticator app</>}
                {m === "email_code" && <><Mail className="w-5 h-5" /> Email me a code</>}
                {m === "recovery_code" && <><KeyRound className="w-5 h-5" /> Use a recovery code</>}
              </button>
            ))}
          </div>
        </div>
      )}

      <p className="mt-8 text-center text-sm text-gray-400">
        Not you?{" "}
        <Link to="/login" className="text-white hover:text-brand-primary transition-colors font-medium">
          Back to sign in
        </Link>
      </p>
    </div>
  );
}
