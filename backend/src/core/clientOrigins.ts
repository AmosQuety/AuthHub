import prisma from "../db/client.js";
import logger from "./logger.js";

// ─────────────────────────────────────────────────────────────────────────────
// Per-application web origins for CORS
//
// Each OAuth client can list the browser origins allowed to call AuthHub
// directly (for example a single-page app doing the PKCE token exchange).
// When a client lists none, its origins are worked out from its redirect URIs,
// so registering `https://app.example.com/auth/callback` is enough to let
// `https://app.example.com` through. ALLOWED_ORIGINS stays for AuthHub's own
// dashboard, which is the only caller that gets credentialed CORS.
// ─────────────────────────────────────────────────────────────────────────────

/** Most origins one application may register explicitly. */
export const MAX_ALLOWED_ORIGINS = 20;

/** How long the set of registered origins is reused before it is read again. */
export const ORIGIN_CACHE_TTL_MS = 60_000;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Turns a URL into the origin a browser would send for it, or null when it
 * can't be a web origin we accept: only https, plus http on loopback hosts
 * for local development. Custom schemes (myapp://callback) have no origin.
 */
export function toWebOrigin(raw: string): string | null {
  if (typeof raw !== "string" || raw.includes("*")) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol === "https:") return url.origin;
  if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) return url.origin;
  return null;
}

/**
 * Checks one origin a developer typed. It must be an origin and nothing more:
 * scheme, host and optional port, with at most a trailing slash. Returns the
 * normalised origin, or null with no wildcards, paths, queries or fragments.
 */
export function parseOriginInput(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const origin = toWebOrigin(trimmed);
  if (!origin) return null;
  const url = new URL(trimmed);
  if (url.pathname !== "/" || url.search || url.hash) return null;
  // Reject anything after the authority other than one optional "/".
  // (new URL() drops a bare "?" or "#", so check the raw text too.)
  const rest = trimmed.slice(trimmed.indexOf("//") + 2).replace(/^[^/?#]*/, "");
  if (rest !== "" && rest !== "/") return null;
  return origin;
}

export type OriginsValidation =
  | { ok: true; origins: string[] }
  | { ok: false; error: string };

/**
 * Validates the `allowedOrigins` field of a create or update request.
 * `undefined` means "not given" and is returned as an empty list, which makes
 * the app use the origins of its redirect URIs.
 */
export function validateAllowedOrigins(input: unknown): OriginsValidation {
  if (input === undefined || input === null) return { ok: true, origins: [] };
  if (!Array.isArray(input)) {
    return { ok: false, error: "allowedOrigins must be an array of origins" };
  }
  if (input.length > MAX_ALLOWED_ORIGINS) {
    return { ok: false, error: `At most ${MAX_ALLOWED_ORIGINS} allowed origins per application` };
  }
  const origins: string[] = [];
  for (const entry of input) {
    const origin = parseOriginInput(entry);
    if (!origin) {
      return {
        ok: false,
        error: `Invalid origin '${String(entry)}'. Use https://host[:port] (http is allowed only for localhost), with no path or wildcard.`,
      };
    }
    if (!origins.includes(origin)) origins.push(origin);
  }
  return { ok: true, origins };
}

/** The origins an application actually allows: its own list, or else those of its redirect URIs. */
export function effectiveOrigins(client: { allowedOrigins?: string[] | null; redirectUris?: string[] | null }): string[] {
  const explicit = (client.allowedOrigins ?? []).map(toWebOrigin).filter((o): o is string => !!o);
  if (explicit.length > 0) return [...new Set(explicit)];
  const derived = (client.redirectUris ?? []).map(toWebOrigin).filter((o): o is string => !!o);
  return [...new Set(derived)];
}

// ─── Cache ───────────────────────────────────────────────────────────────────
// CORS runs on every request, so the registered origins are kept in memory and
// read again at most once a minute. Creating, editing or deleting an app clears
// it at once on this instance; other instances catch up within the TTL.

let cachedOrigins: Set<string> | null = null;
let lastKnown: Set<string> | null = null;
let cachedAt = 0;
let inFlight: Promise<Set<string>> | null = null;
let generation = 0;

async function loadRegisteredOrigins(): Promise<Set<string>> {
  const clients = await prisma.oAuthClient.findMany({
    select: { redirectUris: true, allowedOrigins: true },
  });
  const set = new Set<string>();
  for (const client of clients) {
    for (const origin of effectiveOrigins(client)) set.add(origin);
  }
  return set;
}

async function getRegisteredOrigins(): Promise<Set<string>> {
  const fresh = cachedOrigins && Date.now() - cachedAt < ORIGIN_CACHE_TTL_MS;
  if (fresh) return cachedOrigins!;
  if (inFlight) return inFlight;

  const startedAt = generation;
  const load: Promise<Set<string>> = loadRegisteredOrigins()
    .then((set) => {
      // An app changed while this read ran: don't cache a result that may miss it.
      if (startedAt === generation) {
        cachedOrigins = set;
        cachedAt = Date.now();
      }
      lastKnown = set;
      return set;
    })
    .catch((err) => {
      logger.error({ err }, "cors_origin_cache_refresh_failed");
      // Keep serving the last known set rather than blocking every app;
      // with no set yet, fail closed.
      return lastKnown ?? new Set<string>();
    })
    .finally(() => {
      if (inFlight === load) inFlight = null;
    });
  inFlight = load;
  return load;
}

/** True when `origin` exactly matches an origin of a registered application. */
export async function isRegisteredAppOrigin(origin: string): Promise<boolean> {
  const normalized = toWebOrigin(origin);
  // Browsers send the origin already normalised; anything else is not a match.
  if (!normalized || normalized !== origin) return false;
  const origins = await getRegisteredOrigins();
  return origins.has(origin);
}

/** Call after any create, update or delete of an OAuth client. */
export function invalidateClientOriginCache(): void {
  generation++;
  cachedOrigins = null;
  cachedAt = 0;
  inFlight = null;
}
