import { Request, Response, NextFunction } from "express";
import prisma from "../../db/client.js";
import crypto from "crypto";
import { isWebhookEvent } from "../../services/webhook.service.js";
import { isAllowedWebhookUrl } from "../developer/controller.js";

// ---------------------------------------------------------------------------
// Webhook endpoint management.
//
// Every endpoint belongs to a scope:
//   - a tenant (pass `tenantId`): allowed for the tenant's owner, anyone who
//     owns an app in that tenant, and admins. The endpoint receives events for
//     that tenant's users only.
//   - the platform (no `tenantId`): admins only. The endpoint receives events
//     for users outside any tenant.
// Scoping by tenant keeps one developer from receiving another tenant's (or
// the platform's) user emails and IP addresses.
// ---------------------------------------------------------------------------

type Scope = { ok: true; tenantId: string | null } | { ok: false; status: number; error: string };

const isAdmin = (req: Request) => Array.isArray(req.user?.roles) && req.user!.roles!.includes("ADMIN");

const requestedTenantId = (req: Request): string | undefined => {
    const raw = req.body?.tenantId ?? req.query?.tenantId;
    return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function canManageTenantWebhooks(req: Request, tenantId: string): Promise<boolean> {
    if (!UUID_RE.test(tenantId)) return false;
    if (isAdmin(req)) return true;
    const userId = req.user?.sub;
    if (!userId) return false;
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { ownerId: true } });
    if (!tenant) return false;
    if (tenant.ownerId === userId) return true;
    const ownedClient = await prisma.oAuthClient.findFirst({ where: { tenantId, ownerId: userId }, select: { clientId: true } });
    return !!ownedClient;
}

async function resolveScope(req: Request): Promise<Scope> {
    const tenantId = requestedTenantId(req);
    if (!tenantId) {
        return isAdmin(req)
            ? { ok: true, tenantId: null }
            : { ok: false, status: 400, error: "tenantId is required: choose which app's webhooks to manage" };
    }
    if (!(await canManageTenantWebhooks(req, tenantId))) {
        return { ok: false, status: 404, error: "App not found" };
    }
    return { ok: true, tenantId };
}

export const createWebhookEndpoint = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { url, events, description } = req.body;

        if (!url || !events || !Array.isArray(events) || events.length === 0) {
            res.status(400).json({ error: "URL and events array are required" });
            return;
        }
        if (typeof url !== "string" || !isAllowedWebhookUrl(url.trim())) {
            res.status(400).json({ error: "Webhook URL must be a valid https:// address" });
            return;
        }
        const unknown = events.filter((e: unknown) => !isWebhookEvent(e));
        if (unknown.length > 0) {
            res.status(400).json({ error: `Unknown events: ${unknown.join(", ")}` });
            return;
        }

        const scope = await resolveScope(req);
        if (!scope.ok) {
            res.status(scope.status).json({ error: scope.error });
            return;
        }

        // Generate a random secret for this endpoint
        const secret = `whsec_${crypto.randomBytes(24).toString("hex")}`;

        const endpoint = await prisma.webhookEndpoint.create({
            data: {
                url: url.trim(),
                events: Array.from(new Set(events as string[])),
                description,
                secret,
                tenantId: scope.tenantId
            }
        });

        res.status(201).json(endpoint);
    } catch (error) {
        next(error);
    }
};

export const listWebhookEndpoints = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const scope = await resolveScope(req);
        if (!scope.ok) {
            res.status(scope.status).json({ error: scope.error });
            return;
        }

        const endpoints = await prisma.webhookEndpoint.findMany({
            where: { tenantId: scope.tenantId },
            include: {
                _count: {
                    select: { deliveries: true }
                }
            },
            orderBy: { createdAt: "desc" }
        });

        res.json(endpoints);
    } catch (error) {
        next(error);
    }
};

/** Loads an endpoint by id if the caller may manage its scope. */
async function findManagedEndpoint(req: Request, id: string) {
    if (!UUID_RE.test(id)) return null;
    const endpoint = await prisma.webhookEndpoint.findUnique({ where: { id } });
    if (!endpoint) return null;
    if (endpoint.tenantId === null) return isAdmin(req) ? endpoint : null;
    return (await canManageTenantWebhooks(req, endpoint.tenantId)) ? endpoint : null;
}

export const deleteWebhookEndpoint = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const endpoint = await findManagedEndpoint(req, String(req.params.id));

        if (!endpoint) {
            res.status(404).json({ error: "Webhook endpoint not found" });
            return;
        }

        await prisma.webhookEndpoint.delete({
            where: { id: endpoint.id }
        });

        res.status(204).send();
    } catch (error) {
        next(error);
    }
};

export const getWebhookDeliveries = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const endpoint = await findManagedEndpoint(req, String(req.params.id));

        if (!endpoint) {
            res.status(404).json({ error: "Webhook endpoint not found" });
            return;
        }

        const deliveries = await prisma.webhookDelivery.findMany({
            where: { webhookEndpointId: endpoint.id },
            orderBy: { createdAt: "desc" },
            take: 50
        });

        res.json(deliveries);
    } catch (error) {
        next(error);
    }
};
