import { Request, Response } from "express";
import crypto from "crypto";
import redis from "../../db/redis.js";

// ---------------------------------------------------------------------------
// OAuth `state` for Google and GitHub sign-in.
//
// The state sent to the provider is a random value. What it stands for
// (tenant client_id, sign-in or link, and the user being linked) is kept in
// Redis for 10 minutes and can be read back once. The same value is set in an
// httpOnly cookie on this browser, and the callback refuses a state that does
// not match the cookie, so another site cannot finish a sign-in or a link in
// someone else's browser (login CSRF).
//
// Linking a provider to an existing account needs proof of who is signed in.
// The browser cannot send a Bearer token on a full-page redirect, so the
// signed-in web app first asks POST /auth/:provider/link for a one-time link
// ticket, then opens GET /auth/:provider?link_ticket=…
// ---------------------------------------------------------------------------

export type SocialProvider = "google" | "github";

export interface SocialState {
  provider: SocialProvider;
  mode: "login" | "link";
  clientId?: string;
  linkUserId?: string;
}

const STATE_TTL_SECONDS = 10 * 60;
const LINK_TICKET_TTL_SECONDS = 60;
export const STATE_COOKIE = "hub_oauth_state";

const stateKey = (state: string) => `hub:oauth:state:${state}`;
const ticketKey = (ticket: string) => `hub:oauth:link:${ticket}`;
const random = () => crypto.randomBytes(32).toString("base64url");

const cookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  // Lax so the cookie comes back on the provider's top-level redirect.
  sameSite: "lax" as const,
  path: "/api/v1/auth",
});

/** Stores a one-time ticket that lets this signed-in user start linking a provider. */
export async function createLinkTicket(provider: SocialProvider, userId: string): Promise<string> {
  const ticket = random();
  await redis.setex(ticketKey(ticket), LINK_TICKET_TTL_SECONDS, JSON.stringify({ provider, userId }));
  return ticket;
}

/** Reads and deletes a link ticket. Returns the user id, or null if unknown, expired or for another provider. */
export async function redeemLinkTicket(provider: SocialProvider, ticket: unknown): Promise<string | null> {
  if (typeof ticket !== "string" || !ticket) return null;
  const raw = await redis.getdel(ticketKey(ticket));
  if (!raw) return null;
  const data = JSON.parse(raw) as { provider: SocialProvider; userId: string };
  return data.provider === provider ? data.userId : null;
}

/** Creates the state for a new provider round trip and binds it to this browser. */
export async function issueSocialState(res: Response, data: SocialState): Promise<string> {
  const state = random();
  await redis.setex(stateKey(state), STATE_TTL_SECONDS, JSON.stringify(data));
  res.cookie(STATE_COOKIE, state, { ...cookieOptions(), maxAge: STATE_TTL_SECONDS * 1000 });
  return state;
}

/**
 * Checks the state on the provider's callback: it must match this browser's
 * cookie, be for this provider and not have been used. Returns null otherwise.
 */
export async function consumeSocialState(req: Request, res: Response, provider: SocialProvider): Promise<SocialState | null> {
  const fromQuery = req.query.state;
  const fromCookie = req.cookies?.[STATE_COOKIE];
  res.clearCookie(STATE_COOKIE, cookieOptions());

  if (typeof fromQuery !== "string" || typeof fromCookie !== "string" || !fromQuery) return null;
  const a = Buffer.from(fromQuery);
  const b = Buffer.from(fromCookie);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  const raw = await redis.getdel(stateKey(fromQuery));
  if (!raw) return null;
  const data = JSON.parse(raw) as SocialState;
  return data.provider === provider ? data : null;
}
