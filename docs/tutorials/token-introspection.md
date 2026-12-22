# Tutorial — Token Introspection

This tutorial shows how a back-end service asks AuthHub whether a token is active. Only a confidential client can do this, because the call needs the client secret. Never call it from a browser or mobile app.

Example (server side)

```js
const credentials = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
const res = await fetch(`${AUTHHUB_URL}/api/v1/auth/introspect`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Basic ${credentials}` },
  body: JSON.stringify({ token: accessToken }),
});
const data = await res.json();
```

When to use it

- Debugging authentication issues.
- Building admin tools.
- Checking a token before calling a downstream API.

Prefer local JWT verification for high-throughput resource servers.
