import { OURA_API_BASE } from './config.js';

const SESSION_KEY = 'oura-analytics-session';
const LEGACY_STORAGE_KEYS = [
  'oura-analytics-tokens',
  'oura-analytics-sqlite',
];
const LEGACY_SESSION_KEYS = [
  'oura-analytics-oauth-state',
];

const AUTH_ERROR_MESSAGES = {
  denied: 'Oura authorization was denied.',
  state: 'Authorization could not be verified. Please try connecting again.',
  exchange: 'Could not complete Oura sign-in. Please try again.',
  failed: 'Oura authorization failed. Please try again.',
};

export function getApiBase() {
  if (import.meta.env.DEV) return '';
  return OURA_API_BASE;
}

export function getSessionToken() {
  try {
    return sessionStorage.getItem(SESSION_KEY) || '';
  } catch {
    return '';
  }
}

function saveSessionToken(token) {
  try {
    if (token) sessionStorage.setItem(SESSION_KEY, token);
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* private mode / blocked storage */
  }
}

export function clearSession() {
  saveSessionToken('');
}

export function authHeaders() {
  const token = getSessionToken();
  return token ? { 'X-Session-Token': token } : {};
}

/** Remove legacy Oura tokens and cached SQLite blobs left by older app versions. */
export function purgeLegacyStorage() {
  try {
    for (const key of LEGACY_STORAGE_KEYS) localStorage.removeItem(key);
  } catch {
    /* private mode / blocked storage */
  }
  try {
    for (const key of LEGACY_SESSION_KEYS) sessionStorage.removeItem(key);
  } catch {
    /* private mode / blocked storage */
  }
}

/** Check whether the Worker holds a valid session for the opaque session token. */
export async function checkSession() {
  const token = getSessionToken();
  if (!token) return false;
  try {
    const response = await fetch(`${getApiBase()}/auth/session`, {
      method: 'GET',
      headers: { Accept: 'application/json', ...authHeaders() },
    });
    if (!response.ok) return false;
    const data = await response.json();
    if (!data?.authenticated) {
      clearSession();
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Redirect to the Worker's Authorization Code + PKCE login endpoint. */
export function startOuraLogin() {
  location.assign(`${getApiBase()}/auth/login`);
}

/** Revoke the server-side session and Oura token via the Worker. */
export async function logout() {
  const token = getSessionToken();
  clearSession();
  if (!token) return;
  try {
    await fetch(`${getApiBase()}/auth/logout`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'X-Session-Token': token },
    });
  } catch {
    /* best-effort remote logout; local state is already cleared */
  }
}

/**
 * Consume either `?auth_error=...` or `#handoff=...` after Oura/Worker redirects back.
 * Exchanges the single-use handoff code for an opaque app session token (never Oura tokens).
 */
export async function consumeAuthRedirect() {
  const url = new URL(location.href);
  const errorCode = url.searchParams.get('auth_error');
  const hash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
  const hashParams = new URLSearchParams(hash);
  const handoff = hashParams.get('handoff');

  if (!errorCode && !handoff) return null;

  url.searchParams.delete('auth_error');
  hashParams.delete('handoff');
  const nextSearch = url.searchParams.toString();
  const nextHash = hashParams.toString();
  history.replaceState(
    null,
    '',
    `${url.pathname}${nextSearch ? `?${nextSearch}` : ''}${nextHash ? `#${nextHash}` : ''}`,
  );

  if (errorCode) {
    return {
      message: AUTH_ERROR_MESSAGES[errorCode] || AUTH_ERROR_MESSAGES.failed,
      error: true,
    };
  }

  try {
    const response = await fetch(`${getApiBase()}/auth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ code: handoff }),
    });
    if (!response.ok) {
      return { message: AUTH_ERROR_MESSAGES.exchange, error: true };
    }
    const data = await response.json();
    if (!data?.session_token) {
      return { message: AUTH_ERROR_MESSAGES.exchange, error: true };
    }
    saveSessionToken(data.session_token);
    return { message: 'Connected. Loading your data…', error: false };
  } catch {
    return { message: AUTH_ERROR_MESSAGES.exchange, error: true };
  }
}
