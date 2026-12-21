import { describe, it, expect, beforeAll, afterAll } from "vitest";
import crypto from "crypto";
import * as jose from "jose";

// A key that signed tokens before a rotation. Must be set before the app loads.
const previous = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
process.env.JWT_PREVIOUS_PUBLIC_KEYS = previous.publicKey.replace(/\n/g, "\\n");
process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");

const { default: request } = await import("supertest");
const { default: app } = await import("../index.js");
const { default: prisma } = await import("../db/client.js");
const { hashPassword, verifyToken, getKeyId, encryptSymmetric, decryptSymmetric } = await import("../core/crypto.js");

describe("signing key rotation", () => {
  it("publishes the current and previous keys in the JWKS", async () => {
    const res = await request(app).get("/api/v1/oidc/.well-known/jwks.json");
    expect(res.status).toBe(200);
    expect(res.body.keys).toHaveLength(2);
    expect(res.body.keys[0].kid).toBe(await getKeyId());
    for (const key of res.body.keys) {
      expect(key.use).toBe("sig");
      expect(key.alg).toBe("RS256");
    }
  });

  it("still accepts tokens signed with the previous key", async () => {
    const oldKey = await jose.importPKCS8(previous.privateKey, "RS256");
    const oldKid = await jose.calculateJwkThumbprint(await jose.exportJWK(await jose.importSPKI(previous.publicKey, "RS256")), "sha256");
    const token = await new jose.SignJWT({ sub: "user-1", roles: ["USER"] })
      .setProtectedHeader({ alg: "RS256", kid: oldKid })
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(oldKey);
    const payload = await verifyToken(token);
    expect(payload.sub).toBe("user-1");
  });

  it("rejects tokens signed with an unknown key", async () => {
    const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const token = await new jose.SignJWT({ sub: "user-1" })
      .setProtectedHeader({ alg: "RS256", kid: "unknown" })
      .setExpirationTime("5m")
      .sign(other.privateKey);
    await expect(verifyToken(token)).rejects.toThrow();
  });
});

describe("stored secret encryption", () => {
  it("round-trips with a 64-hex-character ENCRYPTION_KEY", () => {
    const sealed = encryptSymmetric("smtp-password");
    expect(sealed).not.toContain("smtp-password");
    expect(decryptSymmetric(sealed)).toBe("smtp-password");
  });
});

describe("token endpoint client authentication", () => {
  const secret = "basic-secret-" + crypto.randomUUID();
  let clientId: string;

  beforeAll(async () => {
    const client = await prisma.oAuthClient.create({
      data: {
        clientId: `test-basic-${crypto.randomUUID()}`,
        clientSecretHash: await hashPassword(secret),
        isPublic: false,
        redirectUris: [],
        scopes: ["read:reports"],
        name: "Basic Auth Client",
      },
    });
    clientId = client.clientId;
  });

  afterAll(async () => {
    await prisma.oAuthClient.deleteMany({ where: { clientId } });
  });

  const basic = (id: string, pw: string) =>
    "Basic " + Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(pw)}`).toString("base64");

  it("accepts client_secret_basic", async () => {
    const res = await request(app)
      .post("/api/v1/oauth/token")
      .set("Authorization", basic(clientId, secret))
      .type("form")
      .send({ grant_type: "client_credentials" });
    expect(res.status).toBe(200);
    expect(res.body.access_token).toBeTruthy();
  });

  it("rejects a wrong secret in the header", async () => {
    const res = await request(app)
      .post("/api/v1/oauth/token")
      .set("Authorization", basic(clientId, "wrong"))
      .type("form")
      .send({ grant_type: "client_credentials" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_client");
  });

  it("refuses two authentication methods at once", async () => {
    const res = await request(app)
      .post("/api/v1/oauth/token")
      .set("Authorization", basic(clientId, secret))
      .type("form")
      .send({ grant_type: "client_credentials", client_secret: secret });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_request");
  });

  it("advertises every supported method in discovery", async () => {
    const res = await request(app).get("/api/v1/oidc/.well-known/openid-configuration");
    expect(res.body.token_endpoint_auth_methods_supported).toEqual(["client_secret_basic", "client_secret_post", "none"]);
  });
});
