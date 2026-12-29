/** Production default Worker API base; overridden by Vite env when present. */
export const OURA_API_BASE = (
  import.meta.env.VITE_OURA_API_BASE
  || 'https://oura-analytics-proxy.anirudhkumar.workers.dev'
).replace(/\/$/, '');
