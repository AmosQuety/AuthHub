import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import crypto from "crypto";
import app from "../index.js";
import prisma from "../db/client.js";
import { sendMail } from "../core/mailer.js";
import { generateTotpSecret, generateTotpCode, verifyTotpCode } from "../core/totp.js";

vi.mock("../core/mailer.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../core/mailer.js")>()),
  sendMail: vi.fn().mockResolvedValue(undefined),
}));

const PASSWORD = "TestPass123!";
const uniqueEmail = (tag: string) => `mfa_${tag}_${crypto.randomUUID()}@authhub.test`;

const register = (email: string, clientId?: string) =>
  request(app).post("/api/v1/auth/register").send({ email, password: PASSWORD, ...(clientId ? { client_id: clientId } : {}) });

const login = (email: string, clientId?: string) =>
  request(app).post("/api/v1/auth/login").send({ email, password: PASSWORD, ...(clientId ? { client_id: clientId } : {}) });

const userIdFor = async (email: string) => (await prisma.user.findUniqueOrThrow({ where: { email } })).id;

beforeEach(() => {
  vi.mocked(sendMail).mockClear();
});

describe("TOTP code checking", () => {
  it("accepts the current code and rejects wrong or malformed ones", () => {
    const secret = generateTotpSecret();
    const code = generateTotpCode(secret);
    expect(verifyTotpCode(secret, code)).toBe(true);
    expect(verifyTotpCode(secret, code === "000000" ? "111111" : "000000")).toBe(false);
    expect(verifyTotpCode(secret, "12345")).toBe(false);
    expect(verifyTotpCode(secret, undefined)).toBe(false);
  });
});

describe("TOTP enrollment", () => {
  it("only enables TOTP for a correct code", async () => {
    const email = uniqueEmail("enroll");
    await register(email);
    const { body } = await login(email);
    const auth = { Authorization: `Bearer ${body.accessToken}` };

    const enroll = await request(app).post("/api/v1/auth/mfa/totp/enroll").set(auth);
    expect(enroll.status).toBe(200);
    const secret = enroll.body.secret as string;

    const wrongCode = generateTotpCode(secret) === "000000" ? "111111" : "000000";
    const wrong = await request(app).post("/api/v1/auth/mfa/totp/verify").set(auth).send({ code: wrongCode });
    expect(wrong.status).toBe(400);

    const right = await request(app).post("/api/v1/auth/mfa/totp/verify").set(auth).send({ code: generateTotpCode(secret) });
    expect(right.status).toBe(200);

    const method = await prisma.mfaMethod.findFirstOrThrow({ where: { userId: await userIdFor(email), type: "totp" } });
    expect(method.enabled).toBe(true);
  });
});

describe("TOTP code checking", () => {
  it("accepts the current code and rejects wrong or malformed ones", () => {
    const secret = generateTotpSecret();
    const code = generateTotpCode(secret);
    expect(verifyTotpCode(secret, code)).toBe(true);
    expect(verifyTotpCode(secret, code === "000000" ? "111111" : "000000")).toBe(false);
    expect(verifyTotpCode(secret, "12345")).toBe(false);
    expect(verifyTotpCode(secret, undefined)).toBe(false);
  });
});

describe("TOTP enrollment", () => {
  it("only enables TOTP for a correct code", async () => {
    const email = uniqueEmail("enroll");
    await register(email);
    const { body } = await login(email);
    const auth = { Authorization: `Bearer ${body.accessToken}` };

    const enroll = await request(app).post("/api/v1/auth/mfa/totp/enroll").set(auth);
    expect(enroll.status).toBe(200);
    const secret = enroll.body.secret as string;

    const wrongCode = generateTotpCode(secret) === "000000" ? "111111" : "000000";
    const wrong = await request(app).post("/api/v1/auth/mfa/totp/verify").set(auth).send({ code: wrongCode });
    expect(wrong.status).toBe(400);

    const right = await request(app).post("/api/v1/auth/mfa/totp/verify").set(auth).send({ code: generateTotpCode(secret) });
    expect(right.status).toBe(200);

    const method = await prisma.mfaMethod.findFirstOrThrow({ where: { userId: await userIdFor(email), type: "totp" } });
    expect(method.enabled).toBe(true);
  });
});

describe("sign-in with an authenticator app (TOTP)", () => {
  const email = uniqueEmail("totp");
  const secret = generateTotpSecret();

  beforeAll(async () => {
    await register(email);
    await prisma.mfaMethod.create({
      data: { userId: await userIdFor(email), type: "totp", secret, enabled: true },
    });
  });

  it("asks for a second factor in the shape the sign-in page reads", async () => {
    const res = await login(email);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("mfa_required");
    expect(res.body.mfaRequired).toBe(true);
    expect(res.body.mfaToken).toBeTruthy();
    expect(res.body.mfa_token).toBe(res.body.mfaToken);
    expect(res.body.methods).toEqual(["totp"]);
    expect(res.body.accessToken).toBeUndefined();
  });

  it("does not accept the mfa_token as a Bearer token", async () => {
    const { body } = await login(email);
    const res = await request(app).get("/api/v1/auth/me").set("Authorization", `Bearer ${body.mfaToken}`);
    expect(res.status).toBe(401);
  });

  it("finishes sign-in with a valid code, keeping the user's roles, and the token works only once", async () => {
    const { body } = await login(email);
    const code = generateTotpCode(secret);

    const res = await request(app).post("/api/v1/auth/mfa/totp/challenge").send({ mfaToken: body.mfaToken, code });
    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeTruthy();
    expect(res.body.user.email).toBe(email);
    expect(res.body.user.roles).toContain("USER");
    expect(([] as string[]).concat(res.headers["set-cookie"] ?? []).join(";")).toContain("refreshToken=");

    const me = await request(app).get("/api/v1/auth/me").set("Authorization", `Bearer ${res.body.accessToken}`);
    expect(me.status).toBe(200);

    const replay = await request(app).post("/api/v1/auth/mfa/totp/challenge").send({ mfa_token: body.mfaToken, code });
    expect(replay.status).toBe(401);
  });

  it("rejects a wrong code", async () => {
    const { body } = await login(email);
    const res = await request(app).post("/api/v1/auth/mfa/totp/challenge").send({ mfa_token: body.mfaToken, code: "000000" === generateTotpCode(secret) ? "111111" : "000000" });
    expect(res.status).toBe(400);
  });

  it("does not offer an emailed code when the user has an authenticator app", async () => {
    const { body } = await login(email);
    const res = await request(app).post("/api/v1/auth/mfa/email/send").send({ mfa_token: body.mfaToken });
    expect(res.status).toBe(400);
    expect(sendMail).not.toHaveBeenCalled();
  });
});

describe("tenant that requires MFA, for a user with no second factor set up", () => {
  const email = uniqueEmail("tenant");
  let tenantId: string;
  let tenantClientId: string;

  beforeAll(async () => {
    tenantClientId = `mfa-tenant_${crypto.randomUUID().slice(0, 8)}`;
    const tenant = await prisma.tenant.create({
      data: { name: "MFA Tenant", clientId: tenantClientId, requireMfa: true },
    });
    tenantId = tenant.id;
    const res = await register(email, tenantClientId);
    expect(res.status).toBe(201);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { tenantId } });
    await prisma.tenant.delete({ where: { id: tenantId } });
  });

  it("emails a 6-digit code and signs in with it", async () => {
    const res = await login(email, tenantClientId);
    expect(res.status).toBe(200);
    expect(res.body.methods).toEqual(["email_code"]);
    expect(res.body.emailCodeSent).toBe(true);

    expect(sendMail).toHaveBeenCalledTimes(1);
    const mail = vi.mocked(sendMail).mock.calls[0][0];
    expect(mail.to).toBe(email);
    expect(mail.subject).toContain("MFA Tenant");
    const code = /(\d{6})/.exec(mail.html)?.[1];
    expect(code).toBeTruthy();

    const wrong = await request(app).post("/api/v1/auth/mfa/email/challenge").send({ mfa_token: res.body.mfaToken, code: code === "123456" ? "654321" : "123456" });
    expect(wrong.status).toBe(400);

    const ok = await request(app).post("/api/v1/auth/mfa/email/challenge").send({ mfa_token: res.body.mfaToken, code });
    expect(ok.status).toBe(200);
    expect(ok.body.accessToken).toBeTruthy();
  });

  it("throws the code away after too many wrong tries", async () => {
    const res = await login(email, tenantClientId);
    const code = /(\d{6})/.exec(vi.mocked(sendMail).mock.calls[0][0].html)![1];
    const wrongCode = code === "000000" ? "999999" : "000000";
    for (let i = 0; i < 5; i++) {
      await request(app).post("/api/v1/auth/mfa/email/challenge").send({ mfa_token: res.body.mfaToken, code: wrongCode });
    }
    const late = await request(app).post("/api/v1/auth/mfa/email/challenge").send({ mfa_token: res.body.mfaToken, code });
    expect(late.status).toBe(400);
  });
});

describe("passkeys as a second factor", () => {
  it("refuses passkey options for an mfa_token that does not offer passkeys", async () => {
    const email = uniqueEmail("pk");
    await register(email);
    await prisma.mfaMethod.create({
      data: { userId: await userIdFor(email), type: "totp", secret: generateTotpSecret(), enabled: true },
    });
    const { body } = await login(email);
    const res = await request(app).post("/api/v1/auth/passkey/auth/options").send({ mfa_token: body.mfaToken });
    expect(res.status).toBe(400);
  });

  it("gives the same answer for unknown emails and accounts without passkeys", async () => {
    const email = uniqueEmail("nopk");
    await register(email);
    const known = await request(app).post("/api/v1/auth/passkey/auth/options").send({ email });
    const unknown = await request(app).post("/api/v1/auth/passkey/auth/options").send({ email: uniqueEmail("ghost") });
    expect(known.status).toBe(400);
    expect(unknown.status).toBe(400);
    expect(known.body.error).toBe(unknown.body.error);
  });
});

describe("token types", () => {
  it("does not accept a refresh token as a Bearer token", async () => {
    const email = uniqueEmail("refresh");
    await register(email);
    const res = await login(email);
    const cookie = ([] as string[]).concat(res.headers["set-cookie"] ?? []).find((c: string) => c.startsWith("refreshToken="))!;
    const refreshToken = cookie.split(";")[0].split("=")[1];

    const me = await request(app).get("/api/v1/auth/me").set("Authorization", `Bearer ${refreshToken}`);
    expect(me.status).toBe(401);
  });

  it("does not let an access token be used to refresh", async () => {
    const email = uniqueEmail("access-refresh");
    await register(email);
    const res = await login(email);
    const refresh = await request(app).post("/api/v1/auth/refresh").set("Cookie", `refreshToken=${res.body.accessToken}`);
    expect(refresh.status).toBe(401);

    // The real session must still be alive afterwards.
    const sessions = await prisma.session.count({ where: { userId: await userIdFor(email) } });
    expect(sessions).toBe(1);
  });
});

describe("recovery codes", () => {
  const email = uniqueEmail("recovery");
  const secret = generateTotpSecret();
  let codes: string[] = [];

  beforeAll(async () => {
    await register(email);
    const { body } = await login(email);
    const auth = { Authorization: `Bearer ${body.accessToken}` };
    await request(app).post("/api/v1/auth/mfa/totp/enroll").set(auth);
    // Swap in a known secret so the test can produce a valid code.
    await prisma.mfaMethod.updateMany({ where: { userId: await userIdFor(email), type: "totp" }, data: { secret } });
    const verify = await request(app).post("/api/v1/auth/mfa/totp/verify").set(auth).send({ code: generateTotpCode(secret) });
    expect(verify.status).toBe(200);
    codes = verify.body.recoveryCodes;
  });

  it("hands out 10 readable codes when TOTP is turned on, storing only hashes", async () => {
    expect(codes).toHaveLength(10);
    for (const c of codes) expect(c).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    const rows = await prisma.mfaMethod.findMany({ where: { userId: await userIdFor(email), type: "recovery_code" } });
    expect(rows).toHaveLength(10);
    for (const r of rows) expect(codes).not.toContain(r.secret);
  });

  it("offers a recovery code at sign-in next to the authenticator app", async () => {
    const { body } = await login(email);
    expect(body.methods).toEqual(["totp", "recovery_code"]);
  });

  it("signs in with a recovery code once, then refuses the same code", async () => {
    const first = await login(email);
    const res = await request(app).post("/api/v1/auth/mfa/recovery/challenge").send({ mfa_token: first.body.mfaToken, code: codes[0].toLowerCase() });
    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeTruthy();

    const second = await login(email);
    const reuse = await request(app).post("/api/v1/auth/mfa/recovery/challenge").send({ mfa_token: second.body.mfaToken, code: codes[0] });
    expect(reuse.status).toBe(400);

    const status = await request(app).get("/api/v1/auth/mfa/recovery-codes").set("Authorization", `Bearer ${res.body.accessToken}`);
    expect(status.body).toEqual({ remaining: 9, total: 10 });
  });

  it("rejects a made-up code", async () => {
    const { body } = await login(email);
    const res = await request(app).post("/api/v1/auth/mfa/recovery/challenge").send({ mfa_token: body.mfaToken, code: "ABCDE-FGHJK" });
    expect(res.status).toBe(400);
  });

  it("makes a new set on request, and the old codes stop working", async () => {
    const login1 = await login(email);
    const signedIn = await request(app).post("/api/v1/auth/mfa/totp/challenge").send({ mfa_token: login1.body.mfaToken, code: generateTotpCode(secret) });
    const auth = { Authorization: `Bearer ${signedIn.body.accessToken}` };

    const fresh = await request(app).post("/api/v1/auth/mfa/recovery-codes").set(auth);
    expect(fresh.status).toBe(200);
    expect(fresh.body.recoveryCodes).toHaveLength(10);

    const login2 = await login(email);
    const old = await request(app).post("/api/v1/auth/mfa/recovery/challenge").send({ mfa_token: login2.body.mfaToken, code: codes[1] });
    expect(old.status).toBe(400);
  });

  it("will not make codes for a user with no authenticator app or passkey", async () => {
    const other = uniqueEmail("norecovery");
    await register(other);
    const { body } = await login(other);
    const res = await request(app).post("/api/v1/auth/mfa/recovery-codes").set("Authorization", `Bearer ${body.accessToken}`);
    expect(res.status).toBe(400);
  });
});
