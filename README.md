# Oura Analytics

Personal recovery analytics for Oura.

**Site:** https://oura-analytics-proxy.anirudhkumar.workers.dev/  
*(The legacy `https://anirudhhkumarr.github.io/oura-analytics/` URL redirects here so authentication cookies stay strictly same-origin.)*

Connect your Oura account to explore timeseries trends, correlations, regression, and clustering.

## Security Model

- **OAuth2 Authorization Code + PKCE (`S256`):** Handled entirely by the Cloudflare Worker (`cloudflare/oura-proxy.js`). Oura access and single-use refresh tokens stay in Cloudflare KV (`SYNC`) and never reach the browser.
- **Session cookies:** The browser receives only an opaque `__Host-oura_session` cookie (`HttpOnly; Secure; SameSite=Lax; Path=/`). Caller-supplied `Authorization` headers are ignored on API routes.
- **Least-privilege permissions:** Requests only `daily`, `heartrate`, `tag`, `workout`, `session`, `spo2`, `ring_configuration`, `stress`, and `heart_health`. Both `email` and `personal` scopes (and `/v2/usercollection/personal_info`) are excluded.
- **In-memory health cache:** Health data is cached only in memory for the current tab (no `localStorage` or `sessionStorage` SQLite persistence) and wiped on disconnect or session expiry. Only non-sensitive UI preferences are saved in `localStorage`.
- **Locked-down proxy & webhooks:** Exact route, method, query-parameter, and CORS origin allowlists; rate limiting; fail-closed webhook HMAC-SHA256 verification, timestamp freshness validation, and KV replay deduplication; authenticated `/webhook/setup`; and strict CSP/security HTTP headers (`public/_headers` + Worker).

> **Single-user access control note:** Because `personal` scope is excluded, the Worker cannot read your Oura `user_id` during OAuth callback. To restrict who can start `/auth/login`, place Cloudflare Access (Zero Trust) in front of `/auth/login` or restrict the app in the Oura Developer Portal.

## Setup (one-time)

1. **Create and bind the `SYNC` KV namespace:**
   ```bash
   npx wrangler kv namespace create SYNC
   ```
   Uncomment `[[kv_namespaces]]` in `cloudflare/wrangler.toml` and paste the namespace `id`.
2. **Set Worker secrets** (run inside `cloudflare/`):
   ```bash
   npx wrangler secret put OURA_CLIENT_ID
   npx wrangler secret put OURA_CLIENT_SECRET
   npx wrangler secret put OURA_WEBHOOK_VERIFICATION_TOKEN
   npx wrangler secret put WEBHOOK_SETUP_SECRET
   ```
3. **Update your Oura Developer Portal app:**
   - Add Redirect URI: `https://oura-analytics-proxy.anirudhkumar.workers.dev/auth/callback`
   - Remove the `email` and `personal` scopes from the app settings.
4. **Optionally register webhook subscriptions** (server-to-server, never from a browser):
   ```bash
   curl -X POST \
     -H "Authorization: Bearer $WEBHOOK_SETUP_SECRET" \
     https://oura-analytics-proxy.anirudhkumar.workers.dev/webhook/setup
   ```
   Renew subscriptions before expiration with `PUT /v2/webhook/subscription/renew/{id}`.

## Local development

```bash
npm install
npx wrangler dev -c cloudflare/wrangler.toml --var DEV_MODE:true --var PUBLIC_WORKER_ORIGIN:http://localhost:5173 --var ALLOWED_ORIGINS:http://localhost:5173
npm run dev
```

*(Note: Oura requires HTTPS redirect URIs for live OAuth callbacks; use a tunnel or deployed Worker when testing real OAuth sign-in.)*

## Checks & Deployment

```bash
npm run lint -- --max-warnings 0
node --test cloudflare/oura-proxy.test.js
npm run build
```

Push to `main` runs lint, Worker security tests, builds the SPA for same-origin Worker Static Assets, deploys the Cloudflare Worker, and publishes a static redirect page to GitHub Pages.
