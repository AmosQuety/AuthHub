import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import request from "supertest";
import crypto from "crypto";
import app from "../index.js";
import prisma from "../db/client.js";
import {
  toWebOrigin,
  parseOriginInput,
  validateAllowedOrigins,
  effectiveOrigins,
  isRegisteredAppOrigin,
  invalidateClientOriginCache,
  MAX_ALLOWED_ORIGINS,
} from "../core/clientOrigins.js";

vi.mock("../core/mailer.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../core/mailer.js")>()),
  sendMail: vi.fn().mockResolvedValue(undefined),
}));

const PASSWORD = "TestPass123!";
const rand = () => crypto.randomUUID().slice(0, 8);

describe("origin parsing", () => {
  it("takes the origin of https redirect URIs and loopback http ones", () => {
    expect(toWebOrigin("https://App.Example.com/auth/callback?x=1")).toBe("https://app.example.com");
    expect(toWebOrigin("https://app.example.com:443/cb")).toBe("https://app.example.com");
    expect(toWebOrigin("https://app.example.com:8443/cb")).toBe("https://app.example.com:8443");
    expect(toWebOrigin("http://localhost:8081/auth/callback")).toBe("http://localhost:8081");
    expect(toWebOrigin("http://127.0.0.1:3000/cb")).toBe("http://127.0.0.1:3000");
  });

  it("gives no origin for custom schemes, plain http, wildcards or credentials in the URL", () => {
    expect(toWebOrigin("com.example.app://callback")).toBeNull();
    expect(toWebOrigin("http://app.example.com/cb")).toBeNull();
    expect(toWebOrigin("https://*.example.com")).toBeNull();
    expect(toWebOrigin("https://user:pass@app.example.com")).toBeNull();
    expect(toWebOrigin("not a url")).toBeNull();
  });

  it("accepts only a bare origin as typed input", () => {
    expect(parseOriginInput("https://app.example.com")).toBe("https://app.example.com");
    expect(parseOriginInput("https://app.example.com/")).toBe("https://app.example.com");
    expect(parseOriginInput("  http://localhost:5173 ")).toBe("http://localhost:5173");
    expect(parseOriginInput("https://app.example.com/path")).toBeNull();
    expect(parseOriginInput("https://app.example.com?")).toBeNull();
    expect(parseOriginInput("https://app.example.com#x")).toBeNull();
    expect(parseOriginInput("*")).toBeNull();
    expect(parseOriginInput(42)).toBeNull();
  });

  it("validates the allowedOrigins field", () => {
    expect(validateAllowedOrigins(undefined)).toEqual({ ok: true, origins: [] });
    expect(validateAllowedOrigins(["https://a.example.com", "https://A.example.com/"])).toEqual({
      ok: true,
      origins: ["https://a.example.com"],
    });
    expect(validateAllowedOrigins("https://a.example.com").ok).toBe(false);
    expect(validateAllowedOrigins(["https://a.example.com/cb"]).ok).toBe(false);
    const tooMany = Array.from({ length: MAX_ALLOWED_ORIGINS + 1 }, (_, i) => `https://a${i}.example.com`);
    expect(validateAllowedOrigins(tooMany).ok).toBe(false);
  });

  it("uses the app's own origins when set, else those of its redirect URIs", () => {
    const redirectUris = ["https://web.example.com/cb", "https://web.example.com/other", "myapp://cb"];
    expect(effectiveOrigins({ redirectUris, allowedOrigins: [] })).toEqual(["https://web.example.com"]);
    expect(effectiveOrigins({ redirectUris, allowedOrigins: ["https://spa.example.com"] })).toEqual([
      "https://spa.example.com",
    ]);
  });
});

describe("CORS for registered applications", () => {
  let token: string;
  let clientId: string;
  let tenantId: string;
  const derivedOrigin = `https://web-${rand()}.example.com`;
  const explicitOrigin = `https://spa-${rand()}.example.com`;
  const unknownOrigin = `https://evil-${rand()}.example.com`;

  beforeAll(async () => {
    const email = `cors_${crypto.randomUUID()}@authhub.test`;
    await request(app).post("/api/v1/auth/register").send({ email, password: PASSWORD });
    const login = await request(app).post("/api/v1/auth/login").send({ email, password: PASSWORD });
    token = login.body.accessToken;

    const created = await request(app)
      .post("/api/v1/developer/clients")
      .set("Authorization", `Bearer ${token}`)
      .send({ name: `CORS App ${rand()}`, redirectUris: [`${derivedOrigin}/auth/callback`], isConfidential: false });
    expect(created.status).toBe(201);
    clientId = created.body.client.clientId;
    tenantId = created.body.tenant.id;
    expect(created.body.client.allowedOrigins).toEqual([]);
    expect(created.body.client.effectiveOrigins).toEqual([derivedOrigin]);
    expect(created.body.client.clientSecretHash).toBeUndefined();
  });

  afterAll(async () => {
    await prisma.oAuthClient.deleteMany({ where: { clientId } });
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    invalidateClientOriginCache();
  });

  const preflight = (origin: string) =>
    request(app)
      .options("/api/v1/oauth/token")
      .set("Origin", origin)
      .set("Access-Control-Request-Method", "POST");

  it("allows an app's redirect URI origin without credentials", async () => {
    const res = await preflight(derivedOrigin);
    expect(res.status).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe(derivedOrigin);
    expect(res.headers["access-control-allow-credentials"]).toBeUndefined();
  });

  it("still gives the dashboard origins from ALLOWED_ORIGINS credentialed CORS", async () => {
    const res = await preflight("http://localhost:5173");
    expect(res.status).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
  });

  it("refuses an origin no app has registered", async () => {
    const res = await preflight(unknownOrigin);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("matches exactly, not by prefix or with a different port", async () => {
    expect(await isRegisteredAppOrigin(`${derivedOrigin}.attacker.com`)).toBe(false);
    expect(await isRegisteredAppOrigin(`${derivedOrigin}:444`)).toBe(false);
    expect(await isRegisteredAppOrigin(derivedOrigin.replace("https:", "http:"))).toBe(false);
    expect(await isRegisteredAppOrigin("null")).toBe(false);
  });

  it("switches to the app's own origins as soon as they are saved", async () => {
    const update = await request(app)
      .patch(`/api/v1/developer/clients/${clientId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ allowedOrigins: [explicitOrigin] });
    expect(update.status).toBe(200);
    expect(update.body.client.allowedOrigins).toEqual([explicitOrigin]);
    expect(update.body.client.clientSecretHash).toBeUndefined();

    expect((await preflight(explicitOrigin)).headers["access-control-allow-origin"]).toBe(explicitOrigin);
    // An explicit list replaces the redirect URI default.
    expect((await preflight(derivedOrigin)).headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("goes back to the redirect URI origins when the list is cleared", async () => {
    const update = await request(app)
      .patch(`/api/v1/developer/clients/${clientId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ allowedOrigins: [] });
    expect(update.status).toBe(200);
    expect((await preflight(derivedOrigin)).headers["access-control-allow-origin"]).toBe(derivedOrigin);
  });

  it("rejects an invalid origin when saving", async () => {
    const res = await request(app)
      .patch(`/api/v1/developer/clients/${clientId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ allowedOrigins: ["https://*.example.com"] });
    expect(res.status).toBe(400);
  });

  it("stops allowing an app's origin once the app is deleted", async () => {
    const extra = await request(app)
      .post("/api/v1/developer/clients")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: `CORS Temp ${rand()}`,
        redirectUris: ["https://temp.example.com/cb"],
        allowedOrigins: [`https://temp-${rand()}.example.com`],
        isConfidential: false,
      });
    expect(extra.status).toBe(201);
    const origin = extra.body.client.allowedOrigins[0];
    expect((await preflight(origin)).headers["access-control-allow-origin"]).toBe(origin);

    const del = await request(app)
      .delete(`/api/v1/developer/clients/${extra.body.client.clientId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(del.status).toBe(200);
    expect((await preflight(origin)).headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("refuses to create an app with an invalid origin", async () => {
    const res = await request(app)
      .post("/api/v1/developer/clients")
      .set("Authorization", `Bearer ${token}`)
      .send({ name: `Bad ${rand()}`, redirectUris: ["https://x.example.com/cb"], allowedOrigins: ["http://x.example.com"] });
    expect(res.status).toBe(400);
  });
});
