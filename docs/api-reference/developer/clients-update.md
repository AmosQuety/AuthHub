# PATCH /api/v1/developer/clients/:id

Purpose

Update an OAuth client's name, redirect URIs, allowed web origins, or confidential/public classification.

Request schema

- Method: PATCH
- Authorization: `Bearer <access_token>`
- Path parameter: `id` = client id
- Body:

```json
{
  "name": "Updated App Name",
  "redirectUris": ["https://app.example.com/callback"],
  "allowedOrigins": ["https://app.example.com", "http://localhost:5173"],
  "isConfidential": true
}
```

All fields are optional. For `allowedOrigins`, leave it out to keep the current list, or send `[]` to go back to the origins of `redirectUris`. A non-empty list replaces that default. The change applies to CORS straight away.

Response schema

- 200 OK

```json
{
  "message": "Client updated successfully",
  "client": {
    "clientId": "client-id",
    "name": "Updated App Name",
    "redirectUris": ["https://app.example.com/callback"],
    "allowedOrigins": ["https://app.example.com", "http://localhost:5173"],
    "effectiveOrigins": ["https://app.example.com", "http://localhost:5173"],
    "isPublic": false
  }
}
```

Error examples

- 401 Unauthorized

```json
{ "error": "Unauthorized" }
```

- 404 Not Found

```json
{ "error": "Client not found" }
```

- 403 Forbidden

```json
{ "error": "Forbidden: You do not own this client" }
```

- 400 Bad Request when an entry in `allowedOrigins` isn't a bare origin (for example it has a path, a wildcard, or uses `http://` for a host other than localhost)

Security notes

- Only the owner of the client can update it.
- Use this endpoint to manage redirect URI changes carefully; exact redirect URI matching is enforced at token exchange.

Common mistakes

- Using a client id not owned by the current user.
- Assuming `isConfidential` is a no-op; it toggles the public/confidential classification.

Related endpoints

- `POST /api/v1/developer/clients`
- `POST /api/v1/developer/clients/:id/rotate`

Source

- [backend/src/modules/developer/controller.ts](https://github.com/AmosQuety/AuthHub/blob/main/backend/src/modules/developer/controller.ts)