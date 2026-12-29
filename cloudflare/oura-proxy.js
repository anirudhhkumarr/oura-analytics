/**
 * Cloudflare Worker: Hardened Oura Analytics BFF, API proxy, and webhook receiver.
 *
 * Frontend stays hosted on GitHub Pages (`https://anirudhhkumarr.github.io/oura-analytics/`).
 *
 * Required secrets (`npx wrangler secret put <NAME>`):
 *   - OURA_CLIENT_ID
 *   - OURA_CLIENT_SECRET
 *   - OURA_WEBHOOK_VERIFICATION_TOKEN
 *   - WEBHOOK_SETUP_SECRET
 *
 * Required bindings / vars (cloudflare/wrangler.toml):
 *   - KV namespace binding: SYNC
 *   - PUBLIC_WORKER_ORIGIN (e.g. https://oura-analytics-proxy.anirudhkumar.workers.dev)
 *   - FRONTEND_ORIGIN (e.g. https://anirudhhkumarr.github.io/oura-analytics/)
 *   - ALLOWED_ORIGINS (comma-separated exact origins)
 *   - Optional rate limiter binding: RATE_LIMITER
 *
 * Security design:
 *   - Authorization Code + PKCE (S256) flow handled entirely on the Worker.
 *   - Oura access/refresh tokens stay exclusively in KV; the browser receives
 *     only a short-lived opaque app session token via a single-use handoff code.
 *   - Caller-supplied Authorization headers are never trusted or forwarded.
 *   - Least-privilege scopes: `email` and `personal` are intentionally excluded.
 */

const OURA_AUTHORIZE_URL = 'https://cloud.ouraring.com/oauth/authorize';
const OURA_TOKEN_URL = 'https://api.ouraring.com/oauth/token';
const OURA_REVOKE_URL = 'https://api.ouraring.com/oauth/revoke';
const OURA_API_ORIGIN = 'https://api.ouraring.com';
const OURA_WEBHOOK_SUBSCRIPTION_URL = `${OURA_API_ORIGIN}/v2/webhook/subscription`;
const USER_AGENT = 'oura-analytics-proxy/1.0';

// Least-privilege scopes: excludes `email` and `personal`.
export const OAUTH_SCOPE = [
  'daily',
  'heartrate',
  'tag',
  'workout',
  'session',
  'spo2',
  'ring_configuration',
  'stress',
  'heart_health',
].join(' ');

// Explicit collection allowlist matching src/lib/oura.js (`personal_info` excluded).
export const ALLOWED_COLLECTIONS = new Set([
  'daily_sleep',
  'daily_readiness',
  'daily_activity',
  'daily_stress',
  'daily_resilience',
  'daily_spo2',
  'daily_cardiovascular_age',
  'vO2_max',
  'sleep_time',
  'sleep',
  'workout',
  'session',
  'rest_mode_period',
  'tag',
  'enhanced_tag',
  'blood_glucose',
  'activation_status',
  'heartrate',
  'ring_battery_level',
  'interbeat_interval',
  'ring_configuration',
]);

const WEBHOOK_DATA_TYPES = [
  'daily_sleep', 'daily_readiness', 'daily_activity', 'daily_stress',
  'daily_resilience', 'daily_spo2', 'daily_cardiovascular_age',
  'vo2_max', 'sleep', 'sleep_time', 'workout', 'session', 'rest_mode_period',
  'tag', 'enhanced_tag', 'ring_configuration', 'blood_glucose', 'activation_status',
];
const WEBHOOK_EVENT_TYPES = ['create', 'update'];
const ALLOWED_WEBHOOK_EVENTS = new Set(['create', 'update', 'delete']);

const ALLOWED_QUERY_PARAMS = new Set([
  'start_date',
  'end_date',
  'start_datetime',
  'end_datetime',
  'next_token',
]);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const UNIX_SECONDS_RE = /^\d{9,11}$/;
const HEX_SHA256_RE = /^[0-9a-fA-F]{64}$/;
const CHALLENGE_RE = /^[A-Za-z0-9._~-]{1,256}$/;
const SAFE_DATA_TYPE_RE = /^[A-Za-z0-9_]{1,64}$/;
const SAFE_NEXT_TOKEN_RE = /^[\x21-\x7E]{1,512}$/;

const MAX_WEBHOOK_BYTES = 64 * 1024;
const MAX_EXCHANGE_BYTES = 2 * 1024;
const OAUTH_TX_TTL_SECONDS = 600;
const HANDOFF_TTL_SECONDS = 60;
const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 24;
const DEFAULT_WEBHOOK_MAX_AGE_SECONDS = 60 * 60;
const WEBHOOK_FUTURE_SKEW_MS = 5 * 60 * 1000;
const MIN_DEDUPE_TTL_SECONDS = 60 * 60 * 24;
const TOKEN_REFRESH_SKEW_MS = 60 * 1000;
const MAX_RATE_BUCKETS = 2048;

const BASE_SECURITY_HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Resource-Policy': 'cross-origin',
};

const isolateBuckets = new Map();

export default {
  async fetch(request, env) {
    return handleRequest(request, env);
  },
};

export async function handleRequest(request, env = {}) {
  const url = new URL(request.url);
  const { pathname } = url;

  if (request.method === 'OPTIONS') {
    return handlePreflight(request, env, pathname);
  }

  if (pathname === '/webhook') {
    return handleWebhook(request, env);
  }

  if (pathname === '/webhook/setup') {
    return handleWebhookSetup(request, env);
  }

  if (pathname === '/auth/login') {
    return handleAuthLogin(request, env, url);
  }

  if (pathname === '/auth/callback') {
    return handleAuthCallback(request, env, url);
  }

  if (pathname === '/auth/exchange') {
    return handleAuthExchange(request, env);
  }

  if (pathname === '/auth/session') {
    return handleAuthSession(request, env);
  }

  if (pathname === '/auth/logout') {
    return handleAuthLogout(request, env);
  }

  if (pathname === '/sync-status') {
    return handleSyncStatus(request, env);
  }

  if (pathname.startsWith('/api/')) {
    return handleApiProxy(request, env, url);
  }

  // Block legacy open-proxy paths even if someone hits /v2/* directly.
  if (pathname.startsWith('/v2/')) {
    return jsonResponse({ error: 'Not found.' }, 404, request, env);
  }

  return jsonResponse({ error: 'Not found.' }, 404, request, env);
}

/* -------------------------------------------------------------------------- */
/* Auth: OAuth2 Authorization Code + PKCE (BFF + one-time handoff)            */
/* -------------------------------------------------------------------------- */

async function handleAuthLogin(request, env, url) {
  if (request.method !== 'GET') {
    return jsonResponse({ error: 'Method not allowed.' }, 405, request, env);
  }

  if (!(await allowRateLimit(request, env, 'auth', 20, 60_000))) {
    return jsonResponse({ error: 'Too many requests.' }, 429, request, env);
  }

  const publicOrigin = getPublicOrigin(env);
  if (!env.OURA_CLIENT_ID || !env.OURA_CLIENT_SECRET || !env.SYNC || !publicOrigin) {
    return jsonResponse({ error: 'Authentication is not configured.' }, 503, request, env);
  }

  const state = randomBase64Url(32);
  const codeVerifier = randomBase64Url(32);
  const codeChallenge = await sha256Base64Url(codeVerifier);
  const redirectUri = `${publicOrigin}/auth/callback`;
  const stateHash = await sha256Hex(state);

  await env.SYNC.put(
    `oauth_tx:${stateHash}`,
    JSON.stringify({ codeVerifier, redirectUri, createdAt: Date.now() }),
    { expirationTtl: OAUTH_TX_TTL_SECONDS },
  );

  const authUrl = new URL(OURA_AUTHORIZE_URL);
  authUrl.search = new URLSearchParams({
    response_type: 'code',
    client_id: String(env.OURA_CLIENT_ID).trim(),
    redirect_uri: redirectUri,
    scope: OAUTH_SCOPE,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  }).toString();

  const isSecure = useSecureCookies(env, url);
  const headers = baseHeaders({ 'Cache-Control': 'no-store', Location: authUrl.toString() });
  headers.append('Set-Cookie', buildCookie(oauthStateCookieName(isSecure), state, {
    maxAge: OAUTH_TX_TTL_SECONDS,
    secure: isSecure,
  }));
  return new Response(null, { status: 302, headers });
}

async function handleAuthCallback(request, env, url) {
  if (request.method !== 'GET') {
    return jsonResponse({ error: 'Method not allowed.' }, 405, request, env);
  }

  if (!(await allowRateLimit(request, env, 'auth', 20, 60_000))) {
    return jsonResponse({ error: 'Too many requests.' }, 429, request, env);
  }

  const publicOrigin = getPublicOrigin(env);
  const frontendUrl = getFrontendUrl(env);
  if (!env.OURA_CLIENT_ID || !env.OURA_CLIENT_SECRET || !env.SYNC || !publicOrigin || !frontendUrl) {
    return jsonResponse({ error: 'Authentication is not configured.' }, 503, request, env);
  }

  const isSecure = useSecureCookies(env, url);
  const clearStateCookie = buildCookie(oauthStateCookieName(isSecure), '', {
    maxAge: 0,
    secure: isSecure,
  });

  const redirectWithError = (code) => {
    const target = new URL(frontendUrl);
    target.searchParams.set('auth_error', code);
    const headers = baseHeaders({ 'Cache-Control': 'no-store', Location: target.toString() });
    headers.append('Set-Cookie', clearStateCookie);
    return new Response(null, { status: 302, headers });
  };

  const oauthError = url.searchParams.get('error');
  if (oauthError) {
    return redirectWithError(oauthError === 'access_denied' ? 'denied' : 'failed');
  }

  const code = url.searchParams.get('code') || '';
  const state = url.searchParams.get('state') || '';
  const cookies = parseCookies(request.headers.get('Cookie'));
  const expectedState = cookies.get(oauthStateCookieName(isSecure)) || '';

  if (!code || code.length > 1024 || !state || !expectedState || !constantTimeEqual(state, expectedState)) {
    return redirectWithError('state');
  }

  const txKey = `oauth_tx:${await sha256Hex(state)}`;
  const rawTx = await env.SYNC.get(txKey);
  // Single-use: delete transaction record immediately before exchanging code.
  await env.SYNC.delete(txKey);
  if (!rawTx) {
    return redirectWithError('state');
  }

  let tx;
  try {
    tx = JSON.parse(rawTx);
  } catch {
    return redirectWithError('state');
  }
  if (!tx?.codeVerifier || !tx?.redirectUri) {
    return redirectWithError('state');
  }

  const tokenData = await exchangeOuraToken(env, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: tx.redirectUri,
    code_verifier: tx.codeVerifier,
  });

  if (!tokenData?.access_token) {
    return redirectWithError('exchange');
  }

  const ttl = getSessionTtlSeconds(env);
  const now = Date.now();
  const expiresInSec = Number(tokenData.expires_in) || 3600;
  const sessionExpiresAt = now + ttl * 1000;
  const sessionId = randomBase64Url(32);
  const sessionKey = `session:${await sha256Hex(sessionId)}`;

  await env.SYNC.put(
    sessionKey,
    JSON.stringify({
      accessToken: tokenData.access_token,
      refreshToken: typeof tokenData.refresh_token === 'string' ? tokenData.refresh_token : null,
      expiresAt: now + expiresInSec * 1000,
      createdAt: now,
      sessionExpiresAt,
    }),
    { expirationTtl: ttl },
  );

  // One-time handoff code sent in URL fragment so GitHub Pages works in all browsers.
  const handoffCode = randomBase64Url(32);
  await env.SYNC.put(
    `handoff:${await sha256Hex(handoffCode)}`,
    JSON.stringify({ sessionId, sessionExpiresAt }),
    { expirationTtl: HANDOFF_TTL_SECONDS },
  );

  const target = new URL(frontendUrl);
  target.hash = `handoff=${handoffCode}`;
  const headers = baseHeaders({ 'Cache-Control': 'no-store', Location: target.toString() });
  headers.append('Set-Cookie', clearStateCookie);
  return new Response(null, { status: 302, headers });
}

async function handleAuthExchange(request, env) {
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, 405, request, env);
  }

  if (!isAllowedStateChangingOrigin(request, env)) {
    return jsonResponse({ error: 'Origin not allowed.' }, 403, request, env, { cors: false });
  }

  if (!env.SYNC) {
    return jsonResponse({ error: 'Authentication is not configured.' }, 503, request, env);
  }

  if (!(await allowRateLimit(request, env, 'auth_exchange', 20, 60_000))) {
    return jsonResponse({ error: 'Too many requests.' }, 429, request, env);
  }

  const rawResult = await readBodyLimited(request, MAX_EXCHANGE_BYTES);
  if (rawResult.tooLarge) {
    return jsonResponse({ error: 'Payload too large.' }, 413, request, env);
  }

  let body;
  try {
    body = JSON.parse(rawResult.text);
  } catch {
    return jsonResponse({ error: 'Invalid request.' }, 400, request, env);
  }

  const code = typeof body?.code === 'string' ? body.code : '';
  if (!code || code.length < 32 || code.length > 128) {
    return jsonResponse({ error: 'Invalid handoff code.' }, 400, request, env);
  }

  const handoffKey = `handoff:${await sha256Hex(code)}`;
  const rawHandoff = await env.SYNC.get(handoffKey);
  await env.SYNC.delete(handoffKey);
  if (!rawHandoff) {
    return jsonResponse({ error: 'Handoff code expired or already used.' }, 401, request, env);
  }

  let handoff;
  try {
    handoff = JSON.parse(rawHandoff);
  } catch {
    return jsonResponse({ error: 'Invalid handoff record.' }, 401, request, env);
  }
  if (!handoff?.sessionId) {
    return jsonResponse({ error: 'Invalid handoff record.' }, 401, request, env);
  }

  return jsonResponse(
    { session_token: handoff.sessionId, expires_at: handoff.sessionExpiresAt || null },
    200,
    request,
    env,
  );
}

async function handleAuthSession(request, env) {
  if (request.method !== 'GET') {
    return jsonResponse({ error: 'Method not allowed.' }, 405, request, env);
  }

  if (hasDisallowedOrigin(request, env)) {
    return jsonResponse({ error: 'Origin not allowed.' }, 403, request, env, { cors: false });
  }

  const loaded = await loadSession(request, env);
  if (!loaded) {
    return jsonResponse({ authenticated: false, expires_at: null }, 200, request, env);
  }
  return jsonResponse(
    { authenticated: true, expires_at: loaded.session.sessionExpiresAt || null },
    200,
    request,
    env,
  );
}

async function handleAuthLogout(request, env) {
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, 405, request, env);
  }

  if (!isAllowedStateChangingOrigin(request, env)) {
    return jsonResponse({ error: 'Origin not allowed.' }, 403, request, env, { cors: false });
  }

  const loaded = await loadSession(request, env);
  if (loaded && env.SYNC) {
    await env.SYNC.delete(loaded.sessionKey);
    if (loaded.session.accessToken) {
      await revokeOuraToken(loaded.session.accessToken).catch(() => {});
    }
  }

  return jsonResponse({ ok: true }, 200, request, env);
}

/* -------------------------------------------------------------------------- */
/* Locked-down API Proxy + /sync-status                                       */
/* -------------------------------------------------------------------------- */

async function handleSyncStatus(request, env) {
  if (request.method !== 'GET') {
    return jsonResponse({ error: 'Method not allowed.' }, 405, request, env);
  }

  if (hasDisallowedOrigin(request, env)) {
    return jsonResponse({ error: 'Origin not allowed.' }, 403, request, env, { cors: false });
  }

  const loaded = await loadSession(request, env);
  if (!loaded) {
    return jsonResponse({ error: 'Authentication required.' }, 401, request, env);
  }

  if (!(await allowRateLimit(request, env, `sync:${loaded.sessionKey}`, 30, 60_000))) {
    return jsonResponse({ error: 'Too many requests.' }, 429, request, env);
  }

  const lastEventAt = await env.SYNC?.get('last_event_at');
  const parsed = lastEventAt ? Number(lastEventAt) : null;
  return jsonResponse(
    { last_event_at: Number.isFinite(parsed) && parsed > 0 ? parsed : null },
    200,
    request,
    env,
  );
}

async function handleApiProxy(request, env, url) {
  if (request.method !== 'GET') {
    return jsonResponse({ error: 'Method not allowed.' }, 405, request, env);
  }

  if (hasDisallowedOrigin(request, env)) {
    return jsonResponse({ error: 'Origin not allowed.' }, 403, request, env, { cors: false });
  }

  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > 0) {
    return jsonResponse({ error: 'Request body not allowed.' }, 400, request, env);
  }

  const match = url.pathname.match(/^\/api\/v2\/usercollection\/([A-Za-z0-9_]+)$/);
  if (!match || !ALLOWED_COLLECTIONS.has(match[1])) {
    return jsonResponse({ error: 'Endpoint not allowed.' }, 403, request, env);
  }

  const validationError = validateQueryParams(url.searchParams);
  if (validationError) {
    return jsonResponse({ error: validationError }, 400, request, env);
  }

  const loaded = await loadSession(request, env);
  if (!loaded) {
    return jsonResponse({ error: 'Authentication required.' }, 401, request, env);
  }

  if (!(await allowRateLimit(request, env, `api:${loaded.sessionKey}`, 120, 60_000))) {
    return jsonResponse({ error: 'Too many requests.' }, 429, request, env);
  }

  let { session } = loaded;
  if (session.expiresAt && Date.now() >= session.expiresAt - TOKEN_REFRESH_SKEW_MS) {
    const refreshed = await refreshSessionTokens(env, loaded.sessionKey, session);
    if (!refreshed) {
      return jsonResponse({ error: 'Session expired. Please reconnect.' }, 401, request, env);
    }
    session = refreshed;
  }

  const expectedPath = `/v2/usercollection/${match[1]}`;
  const target = new URL(expectedPath, OURA_API_ORIGIN);
  for (const [key, value] of url.searchParams.entries()) {
    target.searchParams.set(key, value);
  }
  if (target.origin !== OURA_API_ORIGIN || target.pathname !== expectedPath) {
    return jsonResponse({ error: 'Forbidden upstream target.' }, 403, request, env);
  }

  let upstream = await callOuraGet(target, session.accessToken);
  if (upstream.status === 401) {
    if (!session.refreshToken) {
      await env.SYNC.delete(loaded.sessionKey);
      return jsonResponse({ error: 'Session expired. Please reconnect.' }, 401, request, env);
    }
    const refreshed = await refreshSessionTokens(env, loaded.sessionKey, session, { force: true });
    if (!refreshed) {
      return jsonResponse({ error: 'Session expired. Please reconnect.' }, 401, request, env);
    }
    session = refreshed;
    upstream = await callOuraGet(target, session.accessToken);
  }

  // Never follow upstream redirects with a bearer token attached.
  if (upstream.status >= 300 && upstream.status < 400) {
    return jsonResponse({ error: 'Unexpected upstream redirect.' }, 502, request, env);
  }

  if (upstream.status === 401) {
    // Token is freshly valid/refreshed, so a 401 here indicates collection-level
    // permission/feature access rather than an expired session.
    console.error('oura_collection_unauthorized', { collection: match[1], status: upstream.status });
    return jsonResponse({ error: 'Collection unavailable or unauthorized.' }, 403, request, env);
  }

  const headers = baseHeaders({ 'Cache-Control': 'no-store' });
  const contentType = upstream.headers.get('Content-Type') || 'application/json';
  headers.set('Content-Type', contentType);
  for (const h of ['Retry-After', 'X-RateLimit-Limit', 'X-RateLimit-Window', 'X-RateLimit-Reset']) {
    const val = upstream.headers.get(h);
    if (val) headers.set(h, val);
  }
  applyCorsHeaders(headers, request, env);

  return new Response(upstream.body, { status: upstream.status, headers });
}

function callOuraGet(target, accessToken) {
  return fetch(target.toString(), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
    },
    redirect: 'manual',
  });
}

/* -------------------------------------------------------------------------- */
/* Webhooks (fail-closed, timestamp window, KV replay protection)             */
/* -------------------------------------------------------------------------- */

async function handleWebhook(request, env) {
  // Fail closed when required secrets or replay store are missing.
  if (!env.OURA_CLIENT_SECRET || !env.OURA_WEBHOOK_VERIFICATION_TOKEN || !env.SYNC) {
    return new Response('Webhook receiver unavailable', {
      status: 503,
      headers: baseHeaders({ 'Cache-Control': 'no-store' }),
    });
  }

  if (request.method === 'GET') {
    const url = new URL(request.url);
    const token = url.searchParams.get('verification_token') || '';
    const challenge = url.searchParams.get('challenge') || '';
    if (!CHALLENGE_RE.test(challenge) || !constantTimeEqual(token, env.OURA_WEBHOOK_VERIFICATION_TOKEN)) {
      return new Response('Invalid verification', {
        status: 401,
        headers: baseHeaders({ 'Cache-Control': 'no-store' }),
      });
    }
    return new Response(JSON.stringify({ challenge }), {
      status: 200,
      headers: baseHeaders({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }),
    });
  }

  if (request.method !== 'POST') {
    return new Response('Method not allowed', {
      status: 405,
      headers: baseHeaders({ 'Cache-Control': 'no-store' }),
    });
  }

  if (!(await allowRateLimit(request, env, 'webhook', 60, 60_000))) {
    return new Response('Too many requests', {
      status: 429,
      headers: baseHeaders({ 'Cache-Control': 'no-store' }),
    });
  }

  const rawResult = await readBodyLimited(request, MAX_WEBHOOK_BYTES);
  if (rawResult.tooLarge) {
    return new Response('Payload too large', {
      status: 413,
      headers: baseHeaders({ 'Cache-Control': 'no-store' }),
    });
  }
  const raw = rawResult.text;

  const signature = request.headers.get('x-oura-signature') || '';
  const timestamp = request.headers.get('x-oura-timestamp') || '';

  const maxAgeSeconds = getWebhookMaxAgeSeconds(env);
  if (!isFreshWebhookTimestamp(timestamp, maxAgeSeconds)) {
    return new Response('Invalid or stale timestamp', {
      status: 401,
      headers: baseHeaders({ 'Cache-Control': 'no-store' }),
    });
  }

  const valid = await verifySignature(env.OURA_CLIENT_SECRET, timestamp, raw, signature);
  if (!valid) {
    return new Response('Invalid signature', {
      status: 401,
      headers: baseHeaders({ 'Cache-Control': 'no-store' }),
    });
  }

  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return new Response('Bad JSON', {
      status: 400,
      headers: baseHeaders({ 'Cache-Control': 'no-store' }),
    });
  }

  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    return new Response('Invalid payload', {
      status: 400,
      headers: baseHeaders({ 'Cache-Control': 'no-store' }),
    });
  }

  const eventType = typeof event.event_type === 'string' ? event.event_type.toLowerCase() : '';
  const dataType = typeof event.data_type === 'string' ? event.data_type : '';
  if (!ALLOWED_WEBHOOK_EVENTS.has(eventType) || !SAFE_DATA_TYPE_RE.test(dataType)) {
    return new Response('Invalid event fields', {
      status: 400,
      headers: baseHeaders({ 'Cache-Control': 'no-store' }),
    });
  }

  const objectId = typeof event.object_id === 'string' ? event.object_id : '';
  const eventTime = typeof event.event_time === 'string' ? event.event_time : '';
  const fingerprintInput = objectId && eventTime
    ? `${dataType}|${eventType}|${objectId}|${eventTime}`
    : `${timestamp}|${raw}`;
  const dedupeKey = `wh_seen:${await sha256Hex(fingerprintInput)}`;

  const alreadySeen = await env.SYNC.get(dedupeKey);
  if (alreadySeen) {
    return new Response('ok', {
      status: 200,
      headers: baseHeaders({ 'Cache-Control': 'no-store' }),
    });
  }

  const dedupeTtl = Math.max(maxAgeSeconds + 600, MIN_DEDUPE_TTL_SECONDS);
  await env.SYNC.put(dedupeKey, '1', { expirationTtl: dedupeTtl });
  // Store only the timestamp — never persist raw webhook payloads or user_id.
  await env.SYNC.put('last_event_at', String(Date.now()));

  return new Response('ok', {
    status: 200,
    headers: baseHeaders({ 'Cache-Control': 'no-store' }),
  });
}

async function handleWebhookSetup(request, env) {
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed.' }), {
      status: 405,
      headers: baseHeaders({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }),
    });
  }

  // Administrative route: reject browser cross-origin requests outright.
  if (request.headers.has('Origin')) {
    return new Response(JSON.stringify({ error: 'Forbidden.' }), {
      status: 403,
      headers: baseHeaders({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }),
    });
  }

  if (!(await allowRateLimit(request, env, 'webhook_setup', 5, 60_000))) {
    return new Response(JSON.stringify({ error: 'Too many requests.' }), {
      status: 429,
      headers: baseHeaders({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }),
    });
  }

  const publicOrigin = getPublicOrigin(env);
  if (
    !env.WEBHOOK_SETUP_SECRET
    || !env.OURA_CLIENT_ID
    || !env.OURA_CLIENT_SECRET
    || !env.OURA_WEBHOOK_VERIFICATION_TOKEN
    || !publicOrigin
  ) {
    return new Response(JSON.stringify({ error: 'Webhook setup is not configured.' }), {
      status: 503,
      headers: baseHeaders({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }),
    });
  }

  const authHeader = request.headers.get('Authorization') || '';
  const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!provided || !constantTimeEqual(provided, env.WEBHOOK_SETUP_SECRET)) {
    return new Response(JSON.stringify({ error: 'Unauthorized.' }), {
      status: 401,
      headers: baseHeaders({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }),
    });
  }

  const callbackUrl = `${publicOrigin}/webhook`;
  let createdCount = 0;
  const errors = [];

  for (const data_type of WEBHOOK_DATA_TYPES) {
    for (const event_type of WEBHOOK_EVENT_TYPES) {
      const response = await fetch(OURA_WEBHOOK_SUBSCRIPTION_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': USER_AGENT,
          'x-client-id': String(env.OURA_CLIENT_ID).trim(),
          'x-client-secret': String(env.OURA_CLIENT_SECRET).trim(),
        },
        body: JSON.stringify({
          callback_url: callbackUrl,
          verification_token: env.OURA_WEBHOOK_VERIFICATION_TOKEN,
          event_type,
          data_type,
        }),
        redirect: 'manual',
      });
      if (response.ok) {
        createdCount += 1;
      } else {
        errors.push({ data_type, event_type, status: response.status });
      }
    }
  }

  return new Response(
    JSON.stringify({ created_count: createdCount, errors }),
    {
      status: 200,
      headers: baseHeaders({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }),
    },
  );
}

/* -------------------------------------------------------------------------- */
/* Helpers: Crypto, Sessions, Oura OAuth, Validation, CORS, Security Headers  */
/* -------------------------------------------------------------------------- */

export async function verifySignature(secret, timestamp, rawBody, signatureHeader) {
  if (!secret || !signatureHeader || !timestamp || !HEX_SHA256_RE.test(signatureHeader)) {
    return false;
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}${rawBody}`));
  const expectedHex = bytesToHex(new Uint8Array(digest)).toUpperCase();
  return constantTimeEqual(expectedHex, signatureHeader.toUpperCase());
}

export function isFreshWebhookTimestamp(timestamp, maxAgeSeconds = DEFAULT_WEBHOOK_MAX_AGE_SECONDS, nowMs = Date.now()) {
  if (typeof timestamp !== 'string' || !timestamp) return false;
  let tsMs = NaN;
  if (UNIX_SECONDS_RE.test(timestamp)) {
    tsMs = Number(timestamp) * 1000;
  } else if (DATETIME_RE.test(timestamp)) {
    tsMs = Date.parse(timestamp);
  } else {
    return false;
  }
  if (!Number.isFinite(tsMs)) return false;
  if (tsMs > nowMs + WEBHOOK_FUTURE_SKEW_MS) return false;
  if (nowMs - tsMs > maxAgeSeconds * 1000) return false;
  return true;
}

export function constantTimeEqual(a, b) {
  const encoder = new TextEncoder();
  const bytesA = encoder.encode(String(a));
  const bytesB = encoder.encode(String(b));
  const maxLen = Math.max(bytesA.length, bytesB.length);
  let diff = bytesA.length ^ bytesB.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return bytesToHex(new Uint8Array(digest));
}

async function sha256Base64Url(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return bytesToBase64Url(new Uint8Array(digest));
}

function randomBase64Url(byteLength) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function bytesToBase64Url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function exchangeOuraToken(env, params) {
  const clientId = String(env.OURA_CLIENT_ID || '').trim();
  const clientSecret = String(env.OURA_CLIENT_SECRET || '').trim();
  const basic = btoa(`${clientId}:${clientSecret}`);
  const response = await fetch(OURA_TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
    },
    body: new URLSearchParams(params).toString(),
    redirect: 'manual',
  });
  if (!response.ok) {
    const errBody = await response.json().catch(() => null);
    const errCode = typeof errBody?.error === 'string' ? errBody.error : 'unknown';
    console.error('oura_token_exchange_failed', { status: response.status, error: errCode });
    return null;
  }
  const data = await response.json().catch(() => null);
  return data && typeof data === 'object' ? data : null;
}

async function revokeOuraToken(accessToken) {
  const revokeUrl = new URL(OURA_REVOKE_URL);
  revokeUrl.searchParams.set('access_token', accessToken);
  const res = await fetch(revokeUrl.toString(), {
    method: 'POST',
    headers: { 'User-Agent': USER_AGENT },
    redirect: 'manual',
  });
  if (res.status === 405) {
    await fetch(revokeUrl.toString(), {
      method: 'GET',
      headers: { 'User-Agent': USER_AGENT },
      redirect: 'manual',
    });
  }
}

async function loadSession(request, env) {
  if (!env.SYNC) return null;
  // Opaque app session token only — never treat caller Authorization Bearer as Oura token.
  const sessionId = (request.headers.get('X-Session-Token') || '').trim();
  if (!sessionId || sessionId.length < 32 || sessionId.length > 128) return null;
  const sessionKey = `session:${await sha256Hex(sessionId)}`;
  const raw = await env.SYNC.get(sessionKey);
  if (!raw) return null;
  try {
    const session = JSON.parse(raw);
    if (!session?.accessToken) return null;
    if (session.sessionExpiresAt && Date.now() >= session.sessionExpiresAt) {
      await env.SYNC.delete(sessionKey);
      return null;
    }
    return { sessionKey, session };
  } catch {
    return null;
  }
}

async function refreshSessionTokens(env, sessionKey, currentSession, { force = false } = {}) {
  if (!currentSession.refreshToken || !env.OURA_CLIENT_ID || !env.OURA_CLIENT_SECRET || !env.SYNC) {
    await env.SYNC?.delete(sessionKey);
    return null;
  }

  // Re-read KV right before refreshing to reduce races on single-use refresh tokens.
  const latestRaw = await env.SYNC.get(sessionKey);
  let latest = currentSession;
  if (latestRaw) {
    try {
      latest = JSON.parse(latestRaw) || currentSession;
    } catch {
      latest = currentSession;
    }
  }
  const alreadyRotated = latest?.accessToken && latest.accessToken !== currentSession.accessToken;
  if (alreadyRotated || (!force && latest?.expiresAt && Date.now() < latest.expiresAt - TOKEN_REFRESH_SKEW_MS)) {
    return latest;
  }

  const tokenData = await exchangeOuraToken(env, {
    grant_type: 'refresh_token',
    refresh_token: latest.refreshToken,
  });
  if (!tokenData?.access_token) {
    await env.SYNC.delete(sessionKey);
    return null;
  }

  const now = Date.now();
  const expiresInSec = Number(tokenData.expires_in) || 3600;
  const updated = {
    ...latest,
    accessToken: tokenData.access_token,
    refreshToken: typeof tokenData.refresh_token === 'string' ? tokenData.refresh_token : latest.refreshToken,
    expiresAt: now + expiresInSec * 1000,
  };
  const remainingTtl = updated.sessionExpiresAt
    ? Math.max(60, Math.floor((updated.sessionExpiresAt - now) / 1000))
    : getSessionTtlSeconds(env);
  await env.SYNC.put(sessionKey, JSON.stringify(updated), { expirationTtl: remainingTtl });
  return updated;
}

function validateQueryParams(searchParams) {
  for (const [key, value] of searchParams.entries()) {
    if (!ALLOWED_QUERY_PARAMS.has(key)) {
      return `Unsupported query parameter: ${key}`;
    }
    if ((key === 'start_date' || key === 'end_date') && !DATE_RE.test(value)) {
      return `Invalid date format for ${key}.`;
    }
    if ((key === 'start_datetime' || key === 'end_datetime') && !DATETIME_RE.test(value)) {
      return `Invalid datetime format for ${key}.`;
    }
    if (key === 'next_token' && !SAFE_NEXT_TOKEN_RE.test(value)) {
      return 'Invalid next_token.';
    }
  }
  return null;
}

async function readBodyLimited(request, maxBytes) {
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > maxBytes) {
    return { tooLarge: true, text: '' };
  }
  if (!request.body) {
    return { tooLarge: false, text: '' };
  }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return { tooLarge: true, text: '' };
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { tooLarge: false, text: new TextDecoder().decode(merged) };
}

function parseCookies(cookieHeader) {
  const map = new Map();
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) map.set(key, val);
  }
  return map;
}

function useSecureCookies(env, url) {
  return !(env.DEV_MODE === 'true' && url.protocol === 'http:');
}

function oauthStateCookieName(isSecure) {
  return isSecure ? '__Host-oura_oauth_state' : 'oura_oauth_state';
}

function buildCookie(name, value, { maxAge, secure }) {
  const parts = [`${name}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function getPublicOrigin(env) {
  const raw = (env.PUBLIC_WORKER_ORIGIN || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && !(env.DEV_MODE === 'true' && parsed.protocol === 'http:')) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function getFrontendUrl(env) {
  const raw = (env.FRONTEND_ORIGIN || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && !(env.DEV_MODE === 'true' && parsed.protocol === 'http:')) {
      return null;
    }
    if (!isAllowedOrigin(parsed.origin, env)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function getAllowedOrigins(env) {
  const origins = new Set();
  for (const entry of (env.ALLOWED_ORIGINS || '').split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || (env.DEV_MODE === 'true' && parsed.protocol === 'http:')) {
        origins.add(parsed.origin);
      }
    } catch {
      /* ignore invalid origin entries */
    }
  }
  return origins;
}

export function isAllowedOrigin(origin, env) {
  if (!origin) return false;
  return getAllowedOrigins(env).has(origin);
}

function hasDisallowedOrigin(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin) return false;
  return !isAllowedOrigin(origin, env);
}

function isAllowedStateChangingOrigin(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin) return false;
  return isAllowedOrigin(origin, env);
}

function handlePreflight(request, env, pathname) {
  // Never advertise CORS on webhooks or admin setup endpoints.
  if (pathname === '/webhook' || pathname === '/webhook/setup') {
    return new Response(null, { status: 403, headers: baseHeaders() });
  }
  const origin = request.headers.get('Origin');
  if (!isAllowedOrigin(origin, env)) {
    return new Response(null, { status: 403, headers: baseHeaders() });
  }
  const headers = baseHeaders({
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Session-Token',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  });
  return new Response(null, { status: 204, headers });
}

function applyCorsHeaders(headers, request, env) {
  const origin = request.headers.get('Origin');
  if (!origin) return;
  if (isAllowedOrigin(origin, env)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Vary', 'Origin');
  }
}

function baseHeaders(extra = {}) {
  const headers = new Headers(BASE_SECURITY_HEADERS);
  for (const [key, value] of Object.entries(extra)) {
    headers.set(key, value);
  }
  return headers;
}

function jsonResponse(body, status, request, env, { cors = true } = {}) {
  const headers = baseHeaders({
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  if (cors) applyCorsHeaders(headers, request, env);
  return new Response(JSON.stringify(body), { status, headers });
}

function getSessionTtlSeconds(env) {
  const raw = Number(env.SESSION_TTL_SECONDS || DEFAULT_SESSION_TTL_SECONDS);
  if (!Number.isFinite(raw)) return DEFAULT_SESSION_TTL_SECONDS;
  return Math.min(Math.max(Math.floor(raw), 300), 60 * 60 * 24 * 7);
}

function getWebhookMaxAgeSeconds(env) {
  const raw = Number(env.WEBHOOK_MAX_AGE_SECONDS || DEFAULT_WEBHOOK_MAX_AGE_SECONDS);
  if (!Number.isFinite(raw)) return DEFAULT_WEBHOOK_MAX_AGE_SECONDS;
  return Math.min(Math.max(Math.floor(raw), 60), 60 * 60 * 24);
}

async function allowRateLimit(request, env, scope, limit, windowMs) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const key = `${scope}:${ip}`;

  if (env.RATE_LIMITER && typeof env.RATE_LIMITER.limit === 'function') {
    const result = await env.RATE_LIMITER.limit({ key });
    return Boolean(result?.success);
  }

  // Per-isolate fallback limiter (zero KV write cost).
  const now = Date.now();
  const entry = isolateBuckets.get(key);
  if (!entry || now >= entry.resetAt) {
    if (isolateBuckets.size >= MAX_RATE_BUCKETS) {
      const oldestKey = isolateBuckets.keys().next().value;
      isolateBuckets.delete(oldestKey);
    }
    isolateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= limit) return false;
  entry.count += 1;
  return true;
}
