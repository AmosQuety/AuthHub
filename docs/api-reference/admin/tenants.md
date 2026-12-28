# /api/v1/admin/tenants

Endpoints

- `GET /api/v1/admin/tenants`
- `POST /api/v1/admin/tenants`
- `GET /api/v1/admin/tenants/:id`
- `GET /api/v1/admin/tenants/:id/users`
- `GET /api/v1/admin/tenants/:id/clients`
- `PATCH /api/v1/admin/tenants/:id`
- `DELETE /api/v1/admin/tenants/:id`

Purpose

Manage tenant records in the system.

Behavior

- Create tenants with a generated `clientId` and one-time webhook secret.
- Update branding and policy settings.
- Inspect tenant metadata and related settings. `GET /:id` also returns the owner and counts of the tenant's users, applications and webhook endpoints (`_count`).
- List a tenant's users with `GET /:id/users`. Takes `page` (default 1), `limit` (default 20, at most 100) and `search` (matches email). Returns `users`, `total`, `page` and `limit`. Password hashes are never included.
- List a tenant's applications with `GET /:id/clients`. Returns client ID, name, type, redirect URIs, owner and creation date. Client secrets are never included.
- Delete a tenant only once it's empty. If it still has users or applications, `DELETE /:id` answers `409` with their counts in `users` and `clients`, and changes nothing. Move or remove them first. Deleting an empty tenant also removes its webhook endpoints, and writes a `TENANT_DELETED` audit entry.

Security notes

- Requires the `ADMIN` role.
- Webhook secret is shown only once at creation.
- Deleting a tenant can't be undone. The admin console asks you to type the tenant's name before it deletes one.

Source

- [backend/src/modules/admin/controller.ts](https://github.com/AmosQuety/AuthHub/blob/main/backend/src/modules/admin/controller.ts)
