import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { describe, it, beforeEach, afterEach } from 'node:test';
import {
  ALLOWED_COLLECTIONS,
  OAUTH_SCOPE,
  TokenRefresher,
  constantTimeEqual,
  handleRequest,
  isFreshWebhookTimestamp,
} from './oura-proxy.js';

if (!globalThis.crypto) {
  globalThis.crypto = webcrypto;
}

const WORKER_ORIGIN = 'https://oura-analytics-proxy.anirudhkumar.workers.dev';
const FRONTEND_ORIGIN = 'https://anirudhhkumarr.github.io';
const FRONTEND_URL = `${FRONTEND_ORIGIN}/oura-analytics/`;
const CLIENT_ID = 'client-id-123';
const CLIENT_SECRET = 'client-secret-xyz';
const VERIFY_TOKEN = 'verify-token-abc';
const SETUP_SECRET = 'super-strong-setup-secret-999';

function createMemoryKv() {
  const store = new Map();
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, String(value));
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function makeEnv(overrides = {}) {
  return {
    OURA_CLIENT_ID: CLIENT_ID,
    OURA_CLIENT_SECRET: CLIENT_SECRET,
    OURA_WEBHOOK_VERIFICATION_TOKEN: VERIFY_TOKEN,
    WEBHOOK_SETUP_SECRET: SETUP_SECRET,
    PUBLIC_WORKER_ORIGIN: WORKER_ORIGIN,
    FRONTEND_ORIGIN: FRONTEND_URL,
    ALLOWED_ORIGINS: FRONTEND_ORIGIN,
    SYNC: createMemoryKv(),
    ...overrides,
  };
}

async function signWebhook(secret, timestamp, rawBody) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}${rawBody}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function extractCookie(response, name) {
  const cookies = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('Set-Cookie') || ''];
  for (const header of cookies) {
    const first = header.split(';')[0];
    const [k, v] = first.split('=');
    if (k === name) return { header, value: v };
  }
  return null;
}

describe('oura-proxy security hardening', () => {
  let originalFetch;
  let ipCounter = 0;

  const nextIp = () => {
    ipCounter += 1;
    return `198.51.100.${(ipCounter % 250) + 1}`;
  };

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('excludes email and personal scopes and personal_info collection', () => {
    const scopes = OAUTH_SCOPE.split(/\s+/);
    assert.ok(!scopes.includes('email'));
    assert.ok(!scopes.includes('personal'));
    assert.ok(!ALLOWED_COLLECTIONS.has('personal_info'));
    assert.ok(ALLOWED_COLLECTIONS.has('daily_sleep'));
  });

  it('completes OAuth Authorization Code + PKCE flow with single-use handoff to GitHub Pages', async () => {
    const env = makeEnv();
    const loginRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/login`, { headers: { 'CF-Connecting-IP': nextIp() } }),
      env,
    );
    assert.equal(loginRes.status, 302);
    const location = new URL(loginRes.headers.get('Location'));
    assert.equal(location.origin, 'https://cloud.ouraring.com');
    assert.equal(location.searchParams.get('response_type'), 'code');
    assert.equal(location.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(location.searchParams.get('code_challenge'));
    assert.ok(!location.searchParams.get('scope').includes('email'));
    assert.ok(!location.searchParams.get('scope').includes('personal'));

    const stateCookie = extractCookie(loginRes, '__Host-oura_oauth_state');
    assert.ok(stateCookie);
    assert.match(stateCookie.header, /HttpOnly/i);
    assert.match(stateCookie.header, /Secure/i);
    assert.match(stateCookie.header, /SameSite=Lax/i);

    const state = location.searchParams.get('state');
    assert.equal(stateCookie.value, state);

    let tokenRequestBody = '';
    let tokenAuthHeader = '';
    globalThis.fetch = async (url, init) => {
      assert.equal(url, 'https://api.ouraring.com/oauth/token');
      tokenRequestBody = init.body;
      tokenAuthHeader = init.headers.Authorization;
      assert.ok(init.headers['User-Agent']);
      assert.equal(init.redirect, 'manual');
      return new Response(
        JSON.stringify({
          access_token: 'oura-access-secret',
          refresh_token: 'oura-refresh-secret',
          expires_in: 3600,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const callbackRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/callback?code=abc123&state=${encodeURIComponent(state)}`, {
        headers: {
          Cookie: `__Host-oura_oauth_state=${state}`,
          'CF-Connecting-IP': nextIp(),
        },
      }),
      env,
    );
    assert.equal(callbackRes.status, 302);
    const redirectBack = new URL(callbackRes.headers.get('Location'));
    assert.equal(`${redirectBack.origin}${redirectBack.pathname}`, FRONTEND_URL);
    const handoffCode = new URLSearchParams(redirectBack.hash.slice(1)).get('handoff');
    assert.ok(handoffCode);
    assert.ok(!redirectBack.href.includes('oura-access-secret'));
    assert.match(tokenAuthHeader, /^Basic /);
    assert.match(tokenRequestBody, /grant_type=authorization_code/);
    assert.match(tokenRequestBody, /code_verifier=/);

    // Replaying the same OAuth state must fail because the KV tx was deleted.
    const replayRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/callback?code=abc123&state=${encodeURIComponent(state)}`, {
        headers: {
          Cookie: `__Host-oura_oauth_state=${state}`,
          'CF-Connecting-IP': nextIp(),
        },
      }),
      env,
    );
    assert.equal(replayRes.status, 302);
    assert.equal(new URL(replayRes.headers.get('Location')).searchParams.get('auth_error'), 'state');

    // Exchange single-use handoff code from allowed GitHub Pages origin.
    const badOriginExchange = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/exchange`, {
        method: 'POST',
        headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: handoffCode }),
      }),
      env,
    );
    assert.equal(badOriginExchange.status, 403);

    const exchangeRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/exchange`, {
        method: 'POST',
        headers: { Origin: FRONTEND_ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': nextIp() },
        body: JSON.stringify({ code: handoffCode }),
      }),
      env,
    );
    assert.equal(exchangeRes.status, 200);
    assert.equal(exchangeRes.headers.get('Access-Control-Allow-Origin'), FRONTEND_ORIGIN);
    const exchangeBody = await exchangeRes.json();
    assert.ok(exchangeBody.session_token);
    assert.ok(!exchangeBody.session_token.includes('oura-access-secret'));

    // Replaying handoff code must fail (single-use).
    const handoffReplay = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/exchange`, {
        method: 'POST',
        headers: { Origin: FRONTEND_ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': nextIp() },
        body: JSON.stringify({ code: handoffCode }),
      }),
      env,
    );
    assert.equal(handoffReplay.status, 401);

    // /auth/session returns only auth status, never Oura tokens.
    const sessionRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/session`, {
        headers: { Origin: FRONTEND_ORIGIN, 'X-Session-Token': exchangeBody.session_token },
      }),
      env,
    );
    assert.equal(sessionRes.status, 200);
    const sessionBody = await sessionRes.json();
    assert.equal(sessionBody.authenticated, true);
    assert.equal(sessionBody.access_token, undefined);
    assert.equal(sessionBody.refresh_token, undefined);
  });

  it('rejects OAuth callback when state or cookie is missing or mismatched', async () => {
    const env = makeEnv();
    const res = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/callback?code=abc123`, {
        headers: { 'CF-Connecting-IP': nextIp() },
      }),
      env,
    );
    assert.equal(res.status, 302);
    assert.equal(new URL(res.headers.get('Location')).searchParams.get('auth_error'), 'state');
  });

  it('locks down API proxy: ignores caller Authorization, blocks bad paths/methods/queries/redirects', async () => {
    const env = makeEnv();

    // Even with a Bearer token, callers without an app session get 401.
    const unauth = await handleRequest(
      new Request(`${WORKER_ORIGIN}/api/v2/usercollection/daily_sleep?start_date=2026-12-01&end_date=2026-12-28`, {
        headers: { Authorization: 'Bearer stolen-token' },
      }),
      env,
    );
    assert.equal(unauth.status, 401);

    // Legacy open-proxy paths are rejected.
    const legacy = await handleRequest(new Request(`${WORKER_ORIGIN}/v2/usercollection/daily_sleep`), env);
    assert.equal(legacy.status, 404);

    // personal_info is explicitly blocked.
    const personal = await handleRequest(new Request(`${WORKER_ORIGIN}/api/v2/usercollection/personal_info`), env);
    assert.equal(personal.status, 403);

    // Non-GET blocked.
    const post = await handleRequest(
      new Request(`${WORKER_ORIGIN}/api/v2/usercollection/daily_sleep`, { method: 'POST' }),
      env,
    );
    assert.equal(post.status, 405);

    // Bad query parameter rejected.
    const badQuery = await handleRequest(
      new Request(`${WORKER_ORIGIN}/api/v2/usercollection/daily_sleep?foo=bar`),
      env,
    );
    assert.equal(badQuery.status, 400);

    // /sync-status requires session.
    const syncUnauth = await handleRequest(new Request(`${WORKER_ORIGIN}/sync-status`), env);
    assert.equal(syncUnauth.status, 401);

    // Create a valid session via login + callback + handoff exchange.
    const loginRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/login`, { headers: { 'CF-Connecting-IP': nextIp() } }),
      env,
    );
    const state = new URL(loginRes.headers.get('Location')).searchParams.get('state');
    globalThis.fetch = async () => new Response(
      JSON.stringify({ access_token: 'tok-1', refresh_token: 'ref-1', expires_in: 3600 }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
    const cbRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/callback?code=c&state=${state}`, {
        headers: { Cookie: `__Host-oura_oauth_state=${state}`, 'CF-Connecting-IP': nextIp() },
      }),
      env,
    );
    const handoffCode = new URLSearchParams(new URL(cbRes.headers.get('Location')).hash.slice(1)).get('handoff');
    const exRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/exchange`, {
        method: 'POST',
        headers: { Origin: FRONTEND_ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': nextIp() },
        body: JSON.stringify({ code: handoffCode }),
      }),
      env,
    );
    const sessionToken = (await exRes.json()).session_token;

    let seenHeaders;
    globalThis.fetch = async (_url, init) => {
      seenHeaders = init.headers;
      return new Response(null, { status: 302, headers: { Location: 'https://evil.example' } });
    };
    const redirectRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/api/v2/usercollection/daily_sleep?start_date=2026-12-01&end_date=2026-12-28`, {
        headers: {
          Origin: FRONTEND_ORIGIN,
          'X-Session-Token': sessionToken,
          Authorization: 'Bearer attacker-token',
          'X-Forwarded-For': '1.2.3.4',
        },
      }),
      env,
    );
    assert.equal(redirectRes.status, 502);
    assert.equal(seenHeaders.Authorization, 'Bearer tok-1');
    assert.equal(seenHeaders['X-Forwarded-For'], undefined);
    assert.ok(seenHeaders['User-Agent']);
  });

  it('refreshes single-use Oura refresh tokens and persists the rotated token', async () => {
    const env = makeEnv();
    const loginRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/login`, { headers: { 'CF-Connecting-IP': nextIp() } }),
      env,
    );
    const state = new URL(loginRes.headers.get('Location')).searchParams.get('state');
    globalThis.fetch = async () => new Response(
      JSON.stringify({ access_token: 'old-access', refresh_token: 'old-refresh', expires_in: 1 }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
    const cbRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/callback?code=c&state=${state}`, {
        headers: { Cookie: `__Host-oura_oauth_state=${state}`, 'CF-Connecting-IP': nextIp() },
      }),
      env,
    );
    const handoffCode = new URLSearchParams(new URL(cbRes.headers.get('Location')).hash.slice(1)).get('handoff');
    const exRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/exchange`, {
        method: 'POST',
        headers: { Origin: FRONTEND_ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': nextIp() },
        body: JSON.stringify({ code: handoffCode }),
      }),
      env,
    );
    const sessionToken = (await exRes.json()).session_token;

    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      if (url === 'https://api.ouraring.com/oauth/token') {
        assert.match(init.body, /refresh_token=old-refresh/);
        return new Response(
          JSON.stringify({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      assert.equal(init.headers.Authorization, 'Bearer new-access');
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const apiRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/api/v2/usercollection/daily_sleep`, {
        headers: { Origin: FRONTEND_ORIGIN, 'X-Session-Token': sessionToken },
      }),
      env,
    );
    assert.equal(apiRes.status, 200);
    assert.equal(calls.length, 2);

    const saved = [...env.SYNC.store.entries()].find(([k]) => k.startsWith('session:'))[1];
    assert.match(saved, /new-refresh/);
    assert.ok(!saved.includes('old-refresh'));
  });

  it('returns 403 without deleting session when a single collection returns 401 after refresh', async () => {
    const env = makeEnv();
    const loginRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/login`, { headers: { 'CF-Connecting-IP': nextIp() } }),
      env,
    );
    const state = new URL(loginRes.headers.get('Location')).searchParams.get('state');
    globalThis.fetch = async () => new Response(
      JSON.stringify({ access_token: 'valid-access', refresh_token: 'valid-refresh', expires_in: 86400 }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
    const cbRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/callback?code=c&state=${state}`, {
        headers: { Cookie: `__Host-oura_oauth_state=${state}`, 'CF-Connecting-IP': nextIp() },
      }),
      env,
    );
    const handoffCode = new URLSearchParams(new URL(cbRes.headers.get('Location')).hash.slice(1)).get('handoff');
    const exRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/exchange`, {
        method: 'POST',
        headers: { Origin: FRONTEND_ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': nextIp() },
        body: JSON.stringify({ code: handoffCode }),
      }),
      env,
    );
    const sessionToken = (await exRes.json()).session_token;

    globalThis.fetch = async (url) => {
      if (url === 'https://api.ouraring.com/oauth/token') {
        return new Response(
          JSON.stringify({ access_token: 'refreshed-access', refresh_token: 'refreshed-refresh', expires_in: 86400 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ detail: 'Unauthorized' }), { status: 401 });
    };

    const res = await handleRequest(
      new Request(`${WORKER_ORIGIN}/api/v2/usercollection/blood_glucose`, {
        headers: { Origin: FRONTEND_ORIGIN, 'X-Session-Token': sessionToken },
      }),
      env,
    );
    assert.equal(res.status, 403);

    // Session remains active in KV for the other collections.
    const sessionRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/session`, {
        headers: { Origin: FRONTEND_ORIGIN, 'X-Session-Token': sessionToken },
      }),
      env,
    );
    assert.equal((await sessionRes.json()).authenticated, true);
  });

  it('TokenRefresher coalesces concurrent refreshes into one single-use token call', async () => {
    const env = makeEnv();
    const sessionKey = 'session:test-lock';
    const staleSession = {
      accessToken: 'expired-access',
      refreshToken: 'single-use-refresh',
      expiresAt: Date.now() - 5_000,
      sessionExpiresAt: Date.now() + 3_600_000,
    };
    await env.SYNC.put(sessionKey, JSON.stringify(staleSession));

    let tokenCalls = 0;
    globalThis.fetch = async (url) => {
      assert.equal(url, 'https://api.ouraring.com/oauth/token');
      tokenCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return new Response(
        JSON.stringify({
          access_token: 'fresh-access',
          refresh_token: 'fresh-refresh',
          expires_in: 3600,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const refresher = new TokenRefresher({}, env);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => refresher.fetch(new Request('https://token-refresher.internal/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionKey, currentSession: staleSession, force: false }),
      }))),
    );

    assert.equal(tokenCalls, 1);
    for (const res of results) {
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.ok, true);
      assert.equal(data.session.accessToken, 'fresh-access');
    }
    const stored = JSON.parse(await env.SYNC.get(sessionKey));
    assert.equal(stored.refreshToken, 'fresh-refresh');
  });

  it('fails closed on webhooks, enforces timestamp freshness, signature, size limit, and replay dedupe', async () => {
    const missingEnv = makeEnv({ OURA_CLIENT_SECRET: '' });
    assert.equal(
      (await handleRequest(new Request(`${WORKER_ORIGIN}/webhook?verification_token=${VERIFY_TOKEN}&challenge=ch1`), missingEnv)).status,
      503,
    );

    const env = makeEnv();
    assert.equal(
      (await handleRequest(new Request(`${WORKER_ORIGIN}/webhook?verification_token=wrong&challenge=ch1`), env)).status,
      401,
    );
    const okHandshake = await handleRequest(
      new Request(`${WORKER_ORIGIN}/webhook?verification_token=${VERIFY_TOKEN}&challenge=ch_123`),
      env,
    );
    assert.equal(okHandshake.status, 200);
    assert.deepEqual(await okHandshake.json(), { challenge: 'ch_123' });

    const bigBody = JSON.stringify({ data: 'x'.repeat(70_000) });
    const bigRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/webhook`, {
        method: 'POST',
        body: bigBody,
        headers: { 'CF-Connecting-IP': nextIp() },
      }),
      env,
    );
    assert.equal(bigRes.status, 413);

    const body = JSON.stringify({
      event_type: 'create',
      data_type: 'daily_sleep',
      object_id: 'obj-1',
      event_time: '2026-12-29T00:00:00Z',
      user_id: 'secret-user-id',
    });
    const staleTs = String(Math.floor(Date.now() / 1000) - 7200);
    const staleSig = await signWebhook(CLIENT_SECRET, staleTs, body);
    const staleRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/webhook`, {
        method: 'POST',
        body,
        headers: {
          'x-oura-timestamp': staleTs,
          'x-oura-signature': staleSig,
          'CF-Connecting-IP': nextIp(),
        },
      }),
      env,
    );
    assert.equal(staleRes.status, 401);

    const nowTs = String(Math.floor(Date.now() / 1000));
    const sig = await signWebhook(CLIENT_SECRET, nowTs, body);
    const firstRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/webhook`, {
        method: 'POST',
        body,
        headers: {
          'x-oura-timestamp': nowTs,
          'x-oura-signature': sig,
          'CF-Connecting-IP': nextIp(),
        },
      }),
      env,
    );
    assert.equal(firstRes.status, 200);
    assert.ok(env.SYNC.store.get('last_event_at'));
    assert.equal(env.SYNC.store.has('last_event'), false);

    env.SYNC.store.set('last_event_at', '1000');
    const replayRes = await handleRequest(
      new Request(`${WORKER_ORIGIN}/webhook`, {
        method: 'POST',
        body,
        headers: {
          'x-oura-timestamp': nowTs,
          'x-oura-signature': sig,
          'CF-Connecting-IP': nextIp(),
        },
      }),
      env,
    );
    assert.equal(replayRes.status, 200);
    assert.equal(env.SYNC.store.get('last_event_at'), '1000');
    assert.equal(firstRes.headers.get('Access-Control-Allow-Origin'), null);
  });

  it('protects /webhook/setup with a dedicated secret and rejects browser origins', async () => {
    const env = makeEnv();
    assert.equal(
      (await handleRequest(new Request(`${WORKER_ORIGIN}/webhook/setup`, { method: 'GET' }), env)).status,
      405,
    );
    assert.equal(
      (await handleRequest(new Request(`${WORKER_ORIGIN}/webhook/setup`, {
        method: 'POST',
        headers: { Origin: FRONTEND_ORIGIN, 'CF-Connecting-IP': nextIp() },
      }), env)).status,
      403,
    );
    assert.equal(
      (await handleRequest(new Request(`${WORKER_ORIGIN}/webhook/setup`, {
        method: 'POST',
        headers: { 'CF-Connecting-IP': nextIp() },
      }), env)).status,
      401,
    );

    const noSecretEnv = makeEnv({ WEBHOOK_SETUP_SECRET: '' });
    assert.equal(
      (await handleRequest(new Request(`${WORKER_ORIGIN}/webhook/setup`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${SETUP_SECRET}`, 'CF-Connecting-IP': nextIp() },
      }), noSecretEnv)).status,
      503,
    );

    globalThis.fetch = async (url, init) => {
      assert.equal(url, 'https://api.ouraring.com/v2/webhook/subscription');
      const payload = JSON.parse(init.body);
      assert.equal(payload.callback_url, `${WORKER_ORIGIN}/webhook`);
      return new Response(JSON.stringify({ secret_detail: 'should-not-leak' }), { status: 400 });
    };
    const res = await handleRequest(
      new Request('https://evil-host.example/webhook/setup', {
        method: 'POST',
        headers: { Authorization: `Bearer ${SETUP_SECRET}`, 'CF-Connecting-IP': nextIp() },
      }),
      env,
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.created_count, 0);
    assert.ok(data.errors.length > 0);
    assert.equal(data.errors[0].body, undefined);
  });

  it('enforces strict CORS allowlist limited to GitHub Pages and security headers', async () => {
    const env = makeEnv();
    const badPreflight = await handleRequest(
      new Request(`${WORKER_ORIGIN}/api/v2/usercollection/daily_sleep`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example' },
      }),
      env,
    );
    assert.equal(badPreflight.status, 403);
    assert.equal(badPreflight.headers.get('Access-Control-Allow-Origin'), null);

    const okPreflight = await handleRequest(
      new Request(`${WORKER_ORIGIN}/api/v2/usercollection/daily_sleep`, {
        method: 'OPTIONS',
        headers: { Origin: FRONTEND_ORIGIN },
      }),
      env,
    );
    assert.equal(okPreflight.status, 204);
    assert.equal(okPreflight.headers.get('Access-Control-Allow-Origin'), FRONTEND_ORIGIN);
    assert.match(okPreflight.headers.get('Access-Control-Allow-Headers') || '', /X-Session-Token/);
    assert.equal(okPreflight.headers.get('Vary'), 'Origin');

    // Logout rejects missing Origin (CSRF protection).
    const badLogout = await handleRequest(
      new Request(`${WORKER_ORIGIN}/auth/logout`, { method: 'POST' }),
      env,
    );
    assert.equal(badLogout.status, 403);

    assert.equal(okPreflight.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(okPreflight.headers.get('X-Frame-Options'), 'DENY');
    assert.equal(okPreflight.headers.get('Referrer-Policy'), 'no-referrer');
    assert.match(okPreflight.headers.get('Strict-Transport-Security') || '', /max-age=31536000/);
  });

  it('validates timestamp formats and constant-time equality', () => {
    const now = Date.parse('2026-12-29T00:00:00Z');
    assert.equal(isFreshWebhookTimestamp(String(Math.floor(now / 1000)), 3600, now), true);
    assert.equal(isFreshWebhookTimestamp('2026-12-28T23:45:00Z', 3600, now), true);
    assert.equal(isFreshWebhookTimestamp('2026-12-28T22:00:00Z', 3600, now), false);
    assert.equal(isFreshWebhookTimestamp('2026-12-29T00:10:00Z', 3600, now), false);
    assert.equal(isFreshWebhookTimestamp('not-a-timestamp', 3600, now), false);
    assert.equal(constantTimeEqual('abc', 'abc'), true);
    assert.equal(constantTimeEqual('abc', 'abd'), false);
    assert.equal(constantTimeEqual('abc', 'abcd'), false);
  });
});
