import crypto from "crypto";
import prisma from "../db/client.js";
import logger from "../core/logger.js";

/** Every event AuthHub can send. Keep in sync with docs/webhooks/events.md. */
export const WEBHOOK_EVENTS = [
    "user.created",
    "login.success",
    "session.revoked",
    "mfa.enabled",
] as const;

export type WebhookEventName = (typeof WEBHOOK_EVENTS)[number];

export const isWebhookEvent = (value: unknown): value is WebhookEventName =>
    typeof value === "string" && (WEBHOOK_EVENTS as readonly string[]).includes(value);

/** Description used for the endpoint managed from the Developer Portal's tenant settings. */
export const PORTAL_WEBHOOK_DESCRIPTION = "Developer Portal webhook";

export interface WebhookEvent {
    event: string;
    payload: any;
    tenantId?: string;
}

class WebhookService {
    /**
     * Dispatch an event to all subscribed webhook endpoints
     */
    async dispatch(event: WebhookEvent) {
        try {
            // Find all active endpoints for this tenant (or global ones if tenantId is null)
            const endpoints = await prisma.webhookEndpoint.findMany({
                where: {
                    tenantId: event.tenantId || null,
                    isActive: true,
                    events: {
                        has: event.event
                    }
                }
            });

            if (endpoints.length === 0) return;

            logger.info({ event: event.event, count: endpoints.length }, "Dispatching webhook event");

            // Send to each endpoint in parallel
            await Promise.all(endpoints.map(endpoint => this.deliver(endpoint, event)));
        } catch (error) {
            logger.error({ error, event: event.event }, "Failed to dispatch webhook event");
        }
    }

    /**
     * Deliver a specific event to a specific endpoint
     */
    private async deliver(endpoint: any, event: WebhookEvent) {
        const startTime = Date.now();
        const payloadStr = JSON.stringify({
            id: crypto.randomUUID(),
            timestamp: new Date().toISOString(),
            event: event.event,
            payload: event.payload
        });

        // Generate HMAC signature
        const signature = crypto
            .createHmac("sha256", endpoint.secret)
            .update(payloadStr)
            .digest("hex");

        try {
            const response = await fetch(endpoint.url, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "User-Agent": "AuthHub-Webhook/1.0",
                    "X-AuthHub-Event": event.event,
                    "X-AuthHub-Signature": signature
                },
                body: payloadStr,
                // Short timeout to prevent hanging the event loop
                signal: AbortSignal.timeout(10000)
            });

            const responseBody = await response.text();
            const durationMs = Date.now() - startTime;

            // Log the delivery
            await prisma.webhookDelivery.create({
                data: {
                    webhookEndpointId: endpoint.id,
                    event: event.event,
                    payload: event.payload,
                    statusCode: response.status,
                    responseBody: responseBody.substring(0, 2000), // Cap size
                    durationMs
                }
            });

            logger.info({ url: endpoint.url, status: response.status }, "Webhook delivered");
        } catch (error: any) {
            const durationMs = Date.now() - startTime;
            
            // Log failed delivery
            await prisma.webhookDelivery.create({
                data: {
                    webhookEndpointId: endpoint.id,
                    event: event.event,
                    payload: event.payload,
                    errorMessage: error.message,
                    durationMs
                }
            });

            logger.error({ url: endpoint.url, error: error.message }, "Webhook delivery failed");
        }
    }

    /**
     * Fire-and-forget dispatch. Webhook delivery can take up to 10 s per endpoint,
     * so request handlers (login, register, logout) must never wait for it.
     */
    emit(event: WebhookEvent): void {
        void this.dispatch(event);
    }

    /**
     * Fire-and-forget dispatch for an event about one user. Looks up the user's
     * tenant so the event reaches that tenant's endpoints.
     */
    emitForUser(userId: string | undefined | null, event: WebhookEventName, payload: Record<string, unknown>): void {
        if (!userId) return;
        void (async () => {
            try {
                const user = await prisma.user.findUnique({ where: { id: userId }, select: { tenantId: true } });
                await this.dispatch({ event, payload: { userId, ...payload }, tenantId: user?.tenantId || undefined });
            } catch (error) {
                logger.error({ error, event }, "Failed to resolve tenant for webhook event");
            }
        })();
    }
}

export const webhookService = new WebhookService();
