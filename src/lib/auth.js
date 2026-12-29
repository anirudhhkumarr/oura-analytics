import { OURA_API_BASE } from './config.js';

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
  return OURA_API_BASE;
}

export function fetchCredentialsMode() {
  if (!OURA_API_BASE) return 'same-origin';
  try {
    return new URL(OURA_API_BASE, location.origin).origin === location.origin
      ? 'same-origin'
      : 'include';
  } catch {
    return 'same-origin';
  }
}

/** Remove legacy tokens and cached SQLite blobs left by older app versions. */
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

/** Check whether the Worker holds a valid HttpOnly session cookie. */
export async function checkSession() {
  try {
    const response = await fetch(`${getApiBase()}/auth/session`, {
      method: 'GET',
      credentials: fetchCredentialsMode(),
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return false;
    const data = await response.json();
    return Boolean(data?.authenticated);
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
  try {
    await fetch(`${getApiBase()}/auth/logout`, {
      method: 'POST',
      credentials: fetchCredentialsMode(),
      headers: { Accept: 'application/json' },
    });
  } catch {
    /* best-effort remote logout; local memory state is cleared regardless */
  }
}

/** Surface safe, allowlisted auth error messages returned by /auth/callback. */
export function consumeAuthRedirect() {
  const url = new URL(location.href);
  const errorCode = url.searchParams.get('auth_error');
  if (!errorCode) return null;

  url.searchParams.delete('auth_error');
  const nextSearch = url.searchParams.toString();
  history.replaceState(null, '', `${url.pathname}${nextSearch ? `?${nextSearch}` : ''}${url.hash}`);

  const message = AUTH_ERROR_MESSAGES[errorCode] || AUTH_ERROR_MESSAGES.failed;
  return { message, error: true };
}
