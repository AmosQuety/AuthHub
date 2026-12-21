import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import { decryptSymmetric } from "./crypto.js";
import logger from "./logger.js";

// ---------------------------------------------------------------------------
// Mailer — platform SMTP by default, or a tenant's own SMTP server when the
// tenant has configured one in the Developer Portal (white-label email).
// ---------------------------------------------------------------------------

const DEFAULT_FROM = () => process.env.SMTP_FROM || "AuthHub <no-reply@authhub.dev>";

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || "smtp.gmail.com",
  port: Number(process.env.SMTP_PORT) || 587,
  secure: Number(process.env.SMTP_PORT) === 465, // true for port 465, STARTTLS for 587
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

/** The tenant fields the mailer needs. Matches the Prisma `Tenant` model. */
export interface MailTenant {
  id: string;
  name: string;
  smtpHost?: string | null;
  smtpPort?: number | null;
  smtpUser?: string | null;
  smtpPassHash?: string | null;
  emailFrom?: string | null;
}

interface MailOptions {
  to: string;
  subject: string;
  html: string;
  /** When set, the mail is sent with the tenant's own SMTP server and sender address if configured. */
  tenant?: MailTenant | null;
}

/** True when the tenant has a complete SMTP configuration of its own. */
export const hasTenantSmtp = (tenant?: MailTenant | null): tenant is MailTenant =>
  !!(tenant && tenant.smtpHost && tenant.smtpUser && tenant.smtpPassHash);

const tenantTransports = new Map<string, { key: string; transport: Transporter }>();

const getTenantTransport = (tenant: MailTenant): Transporter => {
  const port = tenant.smtpPort || 587;
  // Rebuild the transport whenever the tenant changes its settings.
  const key = `${tenant.smtpHost}:${port}:${tenant.smtpUser}:${tenant.smtpPassHash}`;
  const cached = tenantTransports.get(tenant.id);
  if (cached && cached.key === key) return cached.transport;

  const transport = nodemailer.createTransport({
    host: tenant.smtpHost!,
    port,
    secure: port === 465,
    auth: { user: tenant.smtpUser!, pass: decryptSymmetric(tenant.smtpPassHash!) },
  });
  tenantTransports.set(tenant.id, { key, transport });
  return transport;
};

/** The sender address for a tenant: its own address, or the platform's with the tenant's name. */
export const fromAddressFor = (tenant?: MailTenant | null): string => {
  if (tenant?.emailFrom) {
    return tenant.emailFrom.includes("<") ? tenant.emailFrom : `${tenant.name} <${tenant.emailFrom}>`;
  }
  return DEFAULT_FROM();
};

export const sendMail = async (opts: MailOptions): Promise<void> => {
  const { tenant } = opts;

  if (hasTenantSmtp(tenant)) {
    try {
      await getTenantTransport(tenant).sendMail({
        from: fromAddressFor(tenant),
        to: opts.to,
        subject: opts.subject,
        html: opts.html,
      });
      return;
    } catch (err) {
      // A broken tenant SMTP setup must not lock that tenant's users out of
      // verification and password-reset mail, so fall back to platform SMTP.
      logger.error({ err, tenantId: tenant.id }, "tenant_smtp_send_failed_falling_back");
    }
  }

  await transporter.sendMail({
    // Platform SMTP can only send from the platform's own verified address.
    from: DEFAULT_FROM(),
    to: opts.to,
    subject: opts.subject,
    html: opts.html,
  });
};

/** Brand name to show in email subjects: the tenant's name, or "AuthHub". */
export const brandName = (tenant?: { name?: string | null } | null): string => tenant?.name || "AuthHub";

// ---------------------------------------------------------------------------
// Pre-built email templates
// ---------------------------------------------------------------------------

export const buildVerificationEmail = (verifyUrl: string): string => `
<div style="font-family:sans-serif;max-width:500px;margin:auto">
  <h2>Verify your email address</h2>
  <p>Click the button below to verify your email. This link expires in <strong>24 hours</strong>.</p>
  <a href="${verifyUrl}" style="display:inline-block;padding:12px 24px;background:#4f46e5;color:#fff;border-radius:6px;text-decoration:none;font-weight:bold">
    Verify Email
  </a>
  <p style="color:#666;font-size:0.85em;margin-top:24px">
    If you didn't create an account, you can safely ignore this email.
  </p>
</div>`;

export const buildPasswordResetEmail = (resetUrl: string): string => `
<div style="font-family:sans-serif;max-width:500px;margin:auto">
  <h2>Reset your password</h2>
  <p>Click the button below to choose a new password. This link expires in <strong>1 hour</strong>.</p>
  <a href="${resetUrl}" style="display:inline-block;padding:12px 24px;background:#dc2626;color:#fff;border-radius:6px;text-decoration:none;font-weight:bold">
    Reset Password
  </a>
  <p style="color:#666;font-size:0.85em;margin-top:24px">
    If you didn't request this, you can safely ignore this email. Your password will not change.
  </p>
</div>`;
