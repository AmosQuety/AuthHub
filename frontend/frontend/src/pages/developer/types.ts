export interface OAuthClient {
  clientId: string;
  name: string;
  isPublic: boolean;
  redirectUris: string[];
  /** Origins the developer set. Empty means "use the redirect URI origins". */
  allowedOrigins?: string[];
  /** The origins AuthHub actually allows for browser (CORS) calls. */
  effectiveOrigins?: string[];
  tenantId: string | null;
  tenant?: any;
  createdAt: string;
}

export interface StatsData {
  totalLogins: number;
  chartData: { date: string; logins: number }[];
}

export interface CreatedClientData {
  clientId: string;
  clientSecret?: string;
  tenantId?: string;
  tenantSlug?: string;
}
