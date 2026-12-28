-- Per-application web origins for CORS. An empty array (the default for every
-- existing application) means the app's allowed origins are worked out from its
-- redirect URIs, so no backfill is needed. "IF NOT EXISTS" keeps this safe to
-- run by hand before `prisma migrate deploy` records it.
ALTER TABLE "oauth_clients" ADD COLUMN IF NOT EXISTS "allowed_origins" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
