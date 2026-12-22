import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import crypto from "crypto";
import app from "../index.js";
import prisma from "../db/client.js";
import { hashPassword } from "../core/crypto.js";

const SECRET = "introspect-secret-" + crypto.randomUUID();
const PASSWORD = "TestPass123!";
let clientId = "";
let publicClientId = "";
let accessToken = "";

const basic = (id: string, pw: string) =>
  "Basic " + Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(pw)}`).toString("base64");

const introspect = (body: Record<string, unknown>, auth?: string) => {
  const req = request(app).post("/api/v1/auth/introspect");
  if (auth) req.set("Authorization", auth);
  return req.send(body);
};

beforeAll(async () => {
  clientId = (await prisma.oAuthClient.create({
    data: {
      clientId: `test-introspect-${crypto.randomUUID()}`,
      clientSecretHash: await hashPassword(SECRET),
      isPublic: false,
      redirectUris: [],
      scopes: ["read:reports"],
      name: "Introspecting Resource Server",
    },
  })).clientId;
  publicClientId = (await prisma.oAuthClient.create({
    data: {
      clientId: `test-introspect-public-${crypto.randomUUID()}`,
      clientSecretHash: "none",
      isPublic: true,
      redirectUris: ["http://localhost/callback"],
      scopes: [],
      name: "Public Client",
    },
  })).clientId;

  const email = `introspect_${crypto.randomUUID()}@authhub.test`;
  await request(app).post("/api/v1/auth/register").send({ email, password: PASSWORD });
  accessToken = (await request(app).post("/api/v1/auth/login").send({ email, password: PASSWORD })).body.accessToken;
});

afterAll(async () => {
  await prisma.oAuthClient.deleteMany({ where: { clientId: { in: [clientId, publicClientId] } } });
});

describe("token introspection", () => {
  it("refuses a caller with no client credentials", async () => {
    const res = await introspect({ token: accessToken });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe("invalid_client");
  });

  it("refuses a wrong secret and a public client", async () => {
    expect((await introspect({ token: accessToken }, basic(clientId, "wrong"))).status).toBe(401);
    expect((await introspect({ token: accessToken, client_id: publicClientId, client_secret: "none" })).status).toBe(401);
  });

  it("answers an authenticated client, with Basic or with form fields", async () => {
    const viaBasic = await introspect({ token: accessToken }, basic(clientId, SECRET));
    expect(viaBasic.status).toBe(200);
    expect(viaBasic.body.active).toBe(true);
    expect(viaBasic.body.token_type).toBe("access_token");
    expect(viaBasic.body.sub).toBeTruthy();

    const viaPost = await introspect({ token: accessToken, client_id: clientId, client_secret: SECRET });
    expect(viaPost.body.active).toBe(true);
  });

  it("reports a garbage token as inactive", async () => {
    const res = await introspect({ token: "not-a-jwt" }, basic(clientId, SECRET));
    expect(res.body).toEqual({ active: false });
  });

  it("reports a token as inactive once its session is revoked", async () => {
    const email = `introspect_revoke_${crypto.randomUUID()}@authhub.test`;
    await request(app).post("/api/v1/auth/register").send({ email, password: PASSWORD });
    const { body } = await request(app).post("/api/v1/auth/login").send({ email, password: PASSWORD });
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    await prisma.session.deleteMany({ where: { userId: user.id } });

    const res = await introspect({ token: body.accessToken }, basic(clientId, SECRET));
    expect(res.body).toEqual({ active: false });
  });

  it("keeps client_credentials tokens active (they have no stored session)", async () => {
    const issued = await request(app)
      .post("/api/v1/oauth/token")
      .set("Authorization", basic(clientId, SECRET))
      .type("form")
      .send({ grant_type: "client_credentials" });
    const res = await introspect({ token: issued.body.access_token }, basic(clientId, SECRET));
    expect(res.body.active).toBe(true);
  });
});
