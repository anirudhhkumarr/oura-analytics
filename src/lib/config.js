/**
 * Optional API base override for non-same-origin setups.
 * Defaults to "" (same-origin relative URLs), which works seamlessly when the
 * app is served by Cloudflare Worker Static Assets or via Vite dev proxy.
 */
export const OURA_API_BASE = (import.meta.env.VITE_OURA_API_BASE || '').replace(/\/$/, '');
