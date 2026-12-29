# Oura Analytics

Personal recovery analytics for Oura.

**Site:** https://anirudhhkumarr.github.io/oura-analytics/  
**Backend Worker:** https://oura-analytics-proxy.anirudhkumar.workers.dev

Connect your Oura account to explore timeseries trends, correlations, regression, and clustering.

## Security Model

- **OAuth2 Authorization Code + PKCE (`S256`):** Handled entirely by the Cloudflare Worker (`cloudflare/oura-proxy.js`). Oura access and single-use refresh tokens stay exclusively in Cloudflare KV (`SYNC`) and never reach the browser.
- **Cross-browser GitHub Pages sessions:** After OAuth callback, the Worker redirects back to GitHub Pages with a single-use handoff code in the URL fragment (`#handoff=...`), which the frontend exchanges via `POST /auth/exchange` for a short-lived opaque app session token (`X-Session-Token` stored in `sessionStorage`, cleared on Disconnect or tab close). Caller-supplied `Authorization` headers are ignored on API routes.
- **Least-privilege permissions:** Requests only `daily`, `heartrate`, `tag`, `workout`, `session`, `spo2`, `ring_configuration`, `stress`, and `heart_health`. Both `email` and `personal` scopes (and `/v2/usercollection/personal_info`) are excluded.
- **In-memory health cache:** Health data is cached only in memory for the current tab (no `localStorage` or `sessionStorage` SQLite persistence) and wiped on disconnect or session expiry. Only non-sensitive UI preferences are saved in `localStorage`.
- **Locked-down proxy & webhooks:** Exact route, method, query-parameter, and CORS origin (`https://anirudhhkumarr.github.io`) allowlists; rate limiting; fail-closed webhook HMAC-SHA256 verification, timestamp freshness validation, and KV replay deduplication; authenticated `/webhook/setup`; and a CSP meta tag in `index.html`.

## Setup (one-time)

1. **Cloudflare KV (`SYNC`)** is bound in `cloudflare/wrangler.toml`.
2. **Worker secrets** (run inside `cloudflare/`):
   ```bash
   npx wrangler secret put OURA_CLIENT_ID
   npx wrangler secret put OURA_CLIENT_SECRET
   npx wrangler secret put OURA_WEBHOOK_VERIFICATION_TOKEN
   npx wrangler secret put WEBHOOK_SETUP_SECRET
   ```
3. **Oura Developer Portal:**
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
npx wrangler dev -c cloudflare/wrangler.toml --var DEV_MODE:true --var PUBLIC_WORKER_ORIGIN:http://localhost:5173 --var FRONTEND_ORIGIN:http://localhost:5173/ --var ALLOWED_ORIGINS:http://localhost:5173
npm run dev
```

## Checks & Deployment

```bash
npm run lint -- --max-warnings 0
node --test cloudflare/oura-proxy.test.js
npm run build
```

Push to `main` runs lint, Worker security tests, deploys the frontend to GitHub Pages, and deploys the Cloudflare Worker backend.
