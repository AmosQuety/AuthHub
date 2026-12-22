import { describe, it, expect, beforeAll } from "vitest";
import request from "supertest";
import crypto from "crypto";
import app from "../index.js";
import redis from "../db/redis.js";

const PASSWORD = "TestPass123!";

const cookieValue = (res: request.Response, name: string): string | undefined => {
  const cookies = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
  const hit = cookies.find((c) => c.startsWith(`${name}=`));
  return hit ? decodeURIComponent(hit.split(";")[0].slice(name.length + 1)) : undefined;
};

const stateFrom = (res: request.Response) => new URL(res.headers.location).searchParams.get("state")!;

beforeAll(() => {
  process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "test-google-client";
  process.env.GITHUB_CLIENT_ID = process.env.GITHUB_CLIENT_ID || "test-github-client";
});

describe("social sign-in state", () => {
  it("sends a random state to Google and binds it to this browser with a cookie", async () => {
    const res = await request(app).get("/api/v1/auth/google?client_id=some-app");
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/^https:\/\/accounts\.google\.com\//);
    const state = stateFrom(res);
    expect(state.length).toBeGreaterThanOrEqual(40);
    expect(cookieValue(res, "hub_oauth_state")).toBe(state);
    // The state no longer carries readable data.
    expect(() => JSON.parse(Buffer.from(state, "base64url").toString("utf8"))).toThrow();
  });

  it("ignores mode=link and user_id in the query string", async () => {
    const res = await request(app).get(`/api/v1/auth/github?mode=link&user_id=${crypto.randomUUID()}`);
    const stored = JSON.parse((await redis.get(`hub:oauth:state:${stateFrom(res)}`))!);
    expect(stored.mode).toBe("login");
    expect(stored.linkUserId).toBeUndefined();
  });

  it("refuses a callback whose state has no matching cookie", async () => {
    const start = await request(app).get("/api/v1/auth/google");
    const state = stateFrom(start);

    const noCookie = await request(app).get(`/api/v1/auth/google/callback?state=${state}&code=x`);
    expect(noCookie.headers.location).toMatch(/error=invalid_state/);

    const wrongCookie = await request(app)
      .get(`/api/v1/auth/google/callback?state=${state}&code=x`)
      .set("Cookie", `hub_oauth_state=${"a".repeat(state.length)}`);
    expect(wrongCookie.headers.location).toMatch(/error=invalid_state/);
  });

  it("accepts a matching state once, and only for the provider it was made for", async () => {
    const start = await request(app).get("/api/v1/auth/google");
    const state = stateFrom(start);
    const cookie = `hub_oauth_state=${state}`;

    const otherProvider = await request(app).get(`/api/v1/auth/github/callback?state=${state}`).set("Cookie", cookie);
    expect(otherProvider.headers.location).toMatch(/error=invalid_state/);

    const start2 = await request(app).get("/api/v1/auth/google");
    const state2 = stateFrom(start2);
    const cookie2 = `hub_oauth_state=${state2}`;
    // No code: the state check passes, then the missing code is reported.
    const first = await request(app).get(`/api/v1/auth/google/callback?state=${state2}`).set("Cookie", cookie2);
    expect(first.headers.location).toMatch(/error=missing_code/);
    const replay = await request(app).get(`/api/v1/auth/google/callback?state=${state2}`).set("Cookie", cookie2);
    expect(replay.headers.location).toMatch(/error=invalid_state/);
  });
});

describe("linking a provider", () => {
  let accessToken = "";

  beforeAll(async () => {
    const email = `social_${crypto.randomUUID()}@authhub.test`;
    await request(app).post("/api/v1/auth/register").send({ email, password: PASSWORD });
    accessToken = (await request(app).post("/api/v1/auth/login").send({ email, password: PASSWORD })).body.accessToken;
  });

  it("needs a signed-in request", async () => {
    const res = await request(app).post("/api/v1/auth/google/link");
    expect(res.status).toBe(401);
  });

  it("gives a one-time address that starts linking for the signed-in user", async () => {
    const res = await request(app).post("/api/v1/auth/google/link").set("Authorization", `Bearer ${accessToken}`);
    expect(res.status).toBe(200);
    // Vitest sets BASE_URL to "/", so read the address relative to a dummy origin.
    const url = new URL(res.body.url, "http://localhost");
    expect(url.pathname).toBe("/api/v1/auth/google");

    const go = await request(app).get(`${url.pathname}${url.search}`);
    expect(go.status).toBe(302);
    expect(go.headers.location).toMatch(/^https:\/\/accounts\.google\.com\//);
    const stored = JSON.parse((await redis.get(`hub:oauth:state:${stateFrom(go)}`))!);
    expect(stored.mode).toBe("link");
    expect(stored.linkUserId).toBeTruthy();

    const again = await request(app).get(`${url.pathname}${url.search}`);
    expect(again.headers.location).toMatch(/error=link_expired/);
  });

  it("does not accept a Google ticket for GitHub", async () => {
    const res = await request(app).post("/api/v1/auth/google/link").set("Authorization", `Bearer ${accessToken}`);
    const ticket = new URL(res.body.url, "http://localhost").searchParams.get("link_ticket");
    const go = await request(app).get(`/api/v1/auth/github?link_ticket=${encodeURIComponent(ticket!)}`);
    expect(go.headers.location).toMatch(/error=link_expired/);
  });
});
