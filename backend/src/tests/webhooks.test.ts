import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import request from "supertest";
import crypto from "crypto";
import app from "../index.js";
import prisma from "../db/client.js";

vi.mock("../core/mailer.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../core/mailer.js")>()),
  sendMail: vi.fn().mockResolvedValue(undefined),
}));

const PASSWORD = "TestPass123!";
const uniqueEmail = (tag: string) => `wh_${tag}_${crypto.randomUUID()}@authhub.test`;

async function signUpAndIn(tag: string) {
  const email = uniqueEmail(tag);
  await request(app).post("/api/v1/auth/register").send({ email, password: PASSWORD });
  const res = await request(app).post("/api/v1/auth/login").send({ email, password: PASSWORD });
  return { email, token: res.body.accessToken as string };
}

const waitFor = async (check: () => boolean, ms = 3000) => {
  const start = Date.now();
  while (!check() && Date.now() - start < ms) await new Promise((r) => setTimeout(r, 25));
};

let developer: { email: string; token: string };
let stranger: { email: string; token: string };
let appClientId: string;
let tenantId: string;
let tenantSlug: string;

beforeAll(async () => {
  developer = await signUpAndIn("dev");
  stranger = await signUpAndIn("stranger");

  const created = await request(app)
    .post("/api/v1/developer/clients")
    .set("Authorization", `Bearer ${developer.token}`)
    .send({ name: `Webhook App ${crypto.randomUUID().slice(0, 6)}`, redirectUris: ["https://app.example.com/cb"], isConfidential: false });
  expect(created.status).toBe(201);
  appClientId = created.body.client.clientId;
  tenantId = created.body.tenant.id;
  tenantSlug = created.body.tenant.clientId;
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.oAuthClient.deleteMany({ where: { clientId: appClientId } });
  await prisma.tenant.deleteMany({ where: { id: tenantId } });
});

describe("Developer Portal tenant settings", () => {
  it("saves settings with a webhook URL and shows it back without the SMTP password", async () => {
    const res = await request(app)
      .patch(`/api/v1/developer/clients/${appClientId}/tenant`)
      .set("Authorization", `Bearer ${developer.token}`)
      .send({
        primaryColor: "#123456",
        smtpHost: "smtp.example.com",
        smtpPort: "587",
        smtpUser: "mailer",
        smtpPass: "s3cret",
        emailFrom: "noreply@example.com",
        webhookUrl: "https://hooks.example.com/authhub",
      });
    expect(res.status).toBe(200);
    expect(res.body.tenant.webhookUrl).toBe("https://hooks.example.com/authhub");
    expect(res.body.tenant.smtpPassHash).toBeUndefined();
    expect(res.body.tenant.hasSmtpPassword).toBe(true);

    const list = await request(app).get("/api/v1/developer/clients").set("Authorization", `Bearer ${developer.token}`);
    const mine = list.body.clients.find((c: any) => c.clientId === appClientId);
    expect(mine.tenant.webhookUrl).toBe("https://hooks.example.com/authhub");
    expect(mine.tenant.smtpPassHash).toBeUndefined();
    expect(mine.tenant.webhookSecret).toBeTruthy();

    const endpoint = await prisma.webhookEndpoint.findFirstOrThrow({ where: { tenantId } });
    expect(endpoint.secret).toBe(mine.tenant.webhookSecret);
    expect(endpoint.events).toEqual(expect.arrayContaining(["user.created", "login.success", "session.revoked", "mfa.enabled"]));
  });

  it("rejects a webhook URL that is not https", async () => {
    const res = await request(app)
      .patch(`/api/v1/developer/clients/${appClientId}/tenant`)
      .set("Authorization", `Bearer ${developer.token}`)
      .send({ webhookUrl: "http://hooks.example.com/authhub" });
    expect(res.status).toBe(400);
  });

  it("removes the endpoint when the webhook URL is cleared", async () => {
    await request(app)
      .patch(`/api/v1/developer/clients/${appClientId}/tenant`)
      .set("Authorization", `Bearer ${developer.token}`)
      .send({ webhookUrl: "" })
      .expect(200);
    expect(await prisma.webhookEndpoint.count({ where: { tenantId } })).toBe(0);
  });
});

describe("webhook management scoping", () => {
  it("refuses platform-wide endpoints for non-admins", async () => {
    const res = await request(app)
      .post("/api/v1/webhooks/mgmt")
      .set("Authorization", `Bearer ${stranger.token}`)
      .send({ url: "https://evil.example.com/hook", events: ["login.success"] });
    expect(res.status).toBe(400);
    expect(await prisma.webhookEndpoint.count({ where: { url: "https://evil.example.com/hook" } })).toBe(0);
  });

  it("refuses another developer's app", async () => {
    const res = await request(app)
      .post("/api/v1/webhooks/mgmt")
      .set("Authorization", `Bearer ${stranger.token}`)
      .send({ tenantId, url: "https://evil.example.com/hook", events: ["login.success"] });
    expect(res.status).toBe(404);

    const list = await request(app).get(`/api/v1/webhooks/mgmt?tenantId=${tenantId}`).set("Authorization", `Bearer ${stranger.token}`);
    expect(list.status).toBe(404);
  });

  it("lets the app's owner add, list and delete endpoints, and checks event names", async () => {
    const bad = await request(app)
      .post("/api/v1/webhooks/mgmt")
      .set("Authorization", `Bearer ${developer.token}`)
      .send({ tenantId, url: "https://hooks.example.com/a", events: ["user.exploded"] });
    expect(bad.status).toBe(400);

    const created = await request(app)
      .post("/api/v1/webhooks/mgmt")
      .set("Authorization", `Bearer ${developer.token}`)
      .send({ tenantId, url: "https://hooks.example.com/a", events: ["user.created"] });
    expect(created.status).toBe(201);
    expect(created.body.tenantId).toBe(tenantId);

    const list = await request(app).get(`/api/v1/webhooks/mgmt?tenantId=${tenantId}`).set("Authorization", `Bearer ${developer.token}`);
    expect(list.body.map((e: any) => e.id)).toContain(created.body.id);

    const strangerDelete = await request(app).delete(`/api/v1/webhooks/mgmt/${created.body.id}`).set("Authorization", `Bearer ${stranger.token}`);
    expect(strangerDelete.status).toBe(404);

    await request(app).delete(`/api/v1/webhooks/mgmt/${created.body.id}`).set("Authorization", `Bearer ${developer.token}`).expect(204);
  });
});

describe("event delivery", () => {
  it("sends session.revoked to the tenant's endpoint on logout, signed with the endpoint secret", async () => {
    await request(app)
      .patch(`/api/v1/developer/clients/${appClientId}/tenant`)
      .set("Authorization", `Bearer ${developer.token}`)
      .send({ webhookUrl: "https://hooks.example.com/events" })
      .expect(200);
    const endpoint = await prisma.webhookEndpoint.findFirstOrThrow({ where: { tenantId } });

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok", { status: 200 }));

    const email = uniqueEmail("tenant-user");
    await request(app).post("/api/v1/auth/register").send({ email, password: PASSWORD, client_id: tenantSlug }).expect(201);
    const loginRes = await request(app).post("/api/v1/auth/login").send({ email, password: PASSWORD, client_id: tenantSlug });
    expect(loginRes.status).toBe(200);
    const cookie = ([] as string[]).concat(loginRes.headers["set-cookie"] ?? []).find((c: string) => c.startsWith("refreshToken="))!.split(";")[0];

    await request(app).post("/api/v1/auth/logout").set("Cookie", cookie).expect(200);

    const revokedCall = () =>
      fetchSpy.mock.calls.find(([, init]) => (init?.headers as Record<string, string>)?.["X-AuthHub-Event"] === "session.revoked");
    await waitFor(() => !!revokedCall());

    const call = revokedCall();
    expect(call).toBeTruthy();
    const [url, init] = call!;
    expect(url).toBe("https://hooks.example.com/events");
    const body = String(init!.body);
    const expectedSig = crypto.createHmac("sha256", endpoint.secret).update(body).digest("hex");
    expect((init!.headers as Record<string, string>)["X-AuthHub-Signature"]).toBe(expectedSig);
    expect(JSON.parse(body).payload.reason).toBe("logout");

    const events = fetchSpy.mock.calls.map(([, init]) => (init?.headers as Record<string, string>)?.["X-AuthHub-Event"]);
    expect(events).toEqual(expect.arrayContaining(["user.created", "login.success", "session.revoked"]));
  });
});
