/**
 * Dedicated token refresh coordinator with per-session locking.
 *
 * Deployed as a SQLite-backed Cloudflare Durable Object (`TokenRefresher`),
 * keyed by `sessionKey` (`idFromName(sessionKey)`). Because a Durable Object
 * instance executes single-threaded, concurrent refresh requests for the same
 * session coalesce onto a single in-flight call to Oura's token endpoint —
 * preventing races on Oura's single-use refresh tokens even when all dashboard
 * collections are fetched in parallel.
 */

const OURA_TOKEN_URL = 'https://api.ouraring.com/oauth/token';
const USER_AGENT = 'oura-analytics-proxy/1.0';
const TOKEN_REFRESH_SKEW_MS = 60 * 1000;
const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 24;

export async function exchangeOuraToken(env, params) {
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

export async function performLockedRefresh(env, sessionKey, currentSession, { force = false, defaultTtlSeconds = DEFAULT_SESSION_TTL_SECONDS } = {}) {
  if (!currentSession?.refreshToken || !env.OURA_CLIENT_ID || !env.OURA_CLIENT_SECRET || !env.SYNC) {
    await env.SYNC?.delete(sessionKey);
    return null;
  }

  const latestRaw = await env.SYNC.get(sessionKey);
  let latest = currentSession;
  if (latestRaw) {
    try {
      latest = JSON.parse(latestRaw) || currentSession;
    } catch {
      latest = currentSession;
    }
  }

  // Another concurrent request already rotated the token.
  const alreadyRotated = Boolean(latest?.accessToken && latest.accessToken !== currentSession.accessToken);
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
    : defaultTtlSeconds;
  await env.SYNC.put(sessionKey, JSON.stringify(updated), { expirationTtl: remainingTtl });
  return updated;
}

/**
 * Durable Object class providing a single-threaded mutex per session for
 * rotating Oura's single-use refresh tokens.
 */
export class TokenRefresher {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.inFlight = null;
  }

  async fetch(request) {
    if (request.method !== 'POST') {
      return new Response('Method not allowed', { status: 405 });
    }

    let payload;
    try {
      payload = await request.json();
    } catch {
      return Response.json({ ok: false, error: 'bad_json' }, { status: 400 });
    }

    const { sessionKey, currentSession, force = false, defaultTtlSeconds = DEFAULT_SESSION_TTL_SECONDS } = payload || {};
    if (!sessionKey || !currentSession) {
      return Response.json({ ok: false, error: 'invalid_payload' }, { status: 400 });
    }

    // Coalesce concurrent refresh requests onto one single-use refresh call.
    if (!this.inFlight) {
      this.inFlight = performLockedRefresh(this.env, sessionKey, currentSession, { force, defaultTtlSeconds })
        .finally(() => {
          this.inFlight = null;
        });
    }

    const session = await this.inFlight;
    if (!session) {
      return Response.json({ ok: false }, { status: 401 });
    }
    return Response.json({ ok: true, session }, { status: 200 });
  }
}

/**
 * Invoke the per-session TokenRefresher Durable Object when bound, or fall back
 * to a direct refresh inside isolated unit tests without DO bindings.
 */
export async function refreshWithLock(env, sessionKey, currentSession, options = {}) {
  if (env.TOKEN_REFRESHER && typeof env.TOKEN_REFRESHER.idFromName === 'function') {
    const id = env.TOKEN_REFRESHER.idFromName(sessionKey);
    const stub = env.TOKEN_REFRESHER.get(id);
    const response = await stub.fetch('https://token-refresher.internal/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionKey,
        currentSession,
        force: Boolean(options.force),
        defaultTtlSeconds: options.defaultTtlSeconds || DEFAULT_SESSION_TTL_SECONDS,
      }),
    });
    if (!response.ok) return null;
    const data = await response.json().catch(() => null);
    return data?.ok ? data.session : null;
  }

  return performLockedRefresh(env, sessionKey, currentSession, options);
}
