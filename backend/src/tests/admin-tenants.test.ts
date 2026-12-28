import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import request from "supertest";
import crypto from "crypto";
import app from "../index.js";
import prisma from "../db/client.js";

vi.mock("../core/mailer.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../core/mailer.js")>()),
  sendMail: vi.fn().mockResolvedValue(undefined),
}));

const PASSWORD = "TestPass123!";
const uniqueEmail = (tag: string) => `tenant_${tag}_${crypto.randomUUID()}@authhub.test`;
const suffix = () => crypto.randomUUID().slice(0, 8);

async function signUpAndIn(tag: string, admin = false) {
  const email = uniqueEmail(tag);
  await request(app).post("/api/v1/auth/register").send({ email, password: PASSWORD });
  if (admin) {
    await prisma.user.update({ where: { email }, data: { roles: ["USER", "ADMIN"] } });
  }
  const res = await request(app).post("/api/v1/auth/login").send({ email, password: PASSWORD });
  return { email, token: res.body.accessToken as string };
}

let admin: { email: string; token: string };
let regular: { email: string; token: string };
let busyTenantId: string;
let clientId: string;
let memberEmail: string;
const createdTenantIds: string[] = [];

beforeAll(async () => {
  admin = await signUpAndIn("admin", true);
  regular = await signUpAndIn("regular");

  const busy = await prisma.tenant.create({ data: { name: `Busy ${suffix()}`, clientId: `busy_${suffix()}` } });
  busyTenantId = busy.id;
  createdTenantIds.push(busy.id);

  memberEmail = uniqueEmail("member");
  await prisma.user.create({ data: { email: memberEmail, tenantId: busyTenantId } });

  const client = await prisma.oAuthClient.create({
    data: {
      clientId: `tenant-test-${crypto.randomUUID()}`,
      clientSecretHash: "none",
      isPublic: true,
      redirectUris: ["https://app.example.com/cb"],
      name: "Tenant Test App",
      tenantId: busyTenantId,
    },
  });
  clientId = client.clientId;
});

afterAll(async () => {
  await prisma.oAuthClient.deleteMany({ where: { clientId } });
  await prisma.user.deleteMany({ where: { email: { in: [memberEmail, admin.email, regular.email] } } });
  await prisma.tenant.deleteMany({ where: { id: { in: createdTenantIds } } });
});

describe("Admin tenant details", () => {
  it("returns the tenant with its counts and owner", async () => {
    const res = await request(app)
      .get(`/api/v1/admin/tenants/${busyTenantId}`)
      .set("Authorization", `Bearer ${admin.token}`);
    expect(res.status).toBe(200);
    expect(res.body.tenant.id).toBe(busyTenantId);
    expect(res.body.tenant._count).toMatchObject({ users: 1, clients: 1, webhooks: 0 });
    expect(res.body.tenant).toHaveProperty("owner");
    expect(res.body.tenant).not.toHaveProperty("smtpPassHash");
    expect(res.body.tenant).not.toHaveProperty("webhookSecret");
  });

  it("lists only that tenant's users, without password hashes", async () => {
    const res = await request(app)
      .get(`/api/v1/admin/tenants/${busyTenantId}/users`)
      .set("Authorization", `Bearer ${admin.token}`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.users).toHaveLength(1);
    expect(res.body.users[0].email).toBe(memberEmail);
    expect(res.body.users[0]).not.toHaveProperty("passwordHash");
  });

  it("filters the tenant's users by email", async () => {
    const res = await request(app)
      .get(`/api/v1/admin/tenants/${busyTenantId}/users?search=nobody-matches-this`)
      .set("Authorization", `Bearer ${admin.token}`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(0);
  });

  it("lists only that tenant's applications, without secrets", async () => {
    const res = await request(app)
      .get(`/api/v1/admin/tenants/${busyTenantId}/clients`)
      .set("Authorization", `Bearer ${admin.token}`);
    expect(res.status).toBe(200);
    expect(res.body.clients).toHaveLength(1);
    expect(res.body.clients[0].clientId).toBe(clientId);
    expect(res.body.clients[0]).not.toHaveProperty("clientSecretHash");
  });

  it("answers 404 for a tenant that doesn't exist", async () => {
    const missing = crypto.randomUUID();
    for (const path of ["", "/users", "/clients"]) {
      const res = await request(app)
        .get(`/api/v1/admin/tenants/${missing}${path}`)
        .set("Authorization", `Bearer ${admin.token}`);
      expect(res.status).toBe(404);
    }
  });

  it("refuses non-admins", async () => {
    for (const path of ["", "/users", "/clients"]) {
      const res = await request(app)
        .get(`/api/v1/admin/tenants/${busyTenantId}${path}`)
        .set("Authorization", `Bearer ${regular.token}`);
      expect(res.status).toBe(403);
    }
    const del = await request(app)
      .delete(`/api/v1/admin/tenants/${busyTenantId}`)
      .set("Authorization", `Bearer ${regular.token}`);
    expect(del.status).toBe(403);
  });
});

describe("Admin tenant delete", () => {
  it("refuses to delete a tenant that still has users or applications", async () => {
    const res = await request(app)
      .delete(`/api/v1/admin/tenants/${busyTenantId}`)
      .set("Authorization", `Bearer ${admin.token}`);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ users: 1, clients: 1 });

    const stillThere = await prisma.tenant.findUnique({ where: { id: busyTenantId } });
    expect(stillThere).not.toBeNull();
    const member = await prisma.user.findUnique({ where: { email: memberEmail } });
    expect(member?.tenantId).toBe(busyTenantId);
  });

  it("deletes an empty tenant and its webhook endpoints", async () => {
    const empty = await prisma.tenant.create({ data: { name: `Empty ${suffix()}`, clientId: `empty_${suffix()}` } });
    createdTenantIds.push(empty.id);
    await prisma.webhookEndpoint.create({
      data: { tenantId: empty.id, url: "https://hooks.example.com/x", secret: "s", events: ["user.created"] },
    });

    const res = await request(app)
      .delete(`/api/v1/admin/tenants/${empty.id}`)
      .set("Authorization", `Bearer ${admin.token}`);
    expect(res.status).toBe(200);
    expect(await prisma.tenant.findUnique({ where: { id: empty.id } })).toBeNull();
    expect(await prisma.webhookEndpoint.count({ where: { tenantId: empty.id } })).toBe(0);
  });

  it("answers 404 when deleting a tenant that doesn't exist", async () => {
    const res = await request(app)
      .delete(`/api/v1/admin/tenants/${crypto.randomUUID()}`)
      .set("Authorization", `Bearer ${admin.token}`);
    expect(res.status).toBe(404);
  });
});
