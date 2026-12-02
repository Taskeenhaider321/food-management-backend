/**
 * Single source of truth for the public frontend (SPA) base URL used in every
 * link the backend hands to users — invitation / password-setup emails,
 * sign-in links, shareable links, etc.
 *
 * Configuration (per deployment):
 *   FRONTEND_URL  e.g. https://app.example.com   (required outside local dev)
 *   NODE_ENV      development | test | staging | production
 *
 * Rules:
 *   - Trailing slashes are stripped so `${base}/path` never produces `//path`.
 *   - Only absolute http(s) URLs without query, hash or credentials are accepted.
 *   - A localhost fallback (http://localhost:3000) is used ONLY when NODE_ENV is
 *     explicitly a local mode (development / test). Anywhere else a missing,
 *     invalid or loopback FRONTEND_URL throws FrontendUrlConfigError so no
 *     email is ever sent with a localhost link.
 */

export const LOCAL_DEV_FRONTEND_URL = 'http://localhost:3000';

const LOCAL_MODES = new Set(['development', 'dev', 'local', 'test']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '[::1]']);

export class FrontendUrlConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FrontendUrlConfigError';
  }
}

type Env = Record<string, string | undefined>;

export function isLocalEnvironment(env: Env = process.env): boolean {
  const mode = (env.NODE_ENV || '').trim().toLowerCase();
  return LOCAL_MODES.has(mode);
}

/**
 * Returns the normalized frontend base URL (no trailing slash) or throws
 * FrontendUrlConfigError when it is missing/invalid for this environment.
 */
export function resolveFrontendBaseUrl(env: Env = process.env): string {
  const raw = (env.FRONTEND_URL || '').trim();
  const local = isLocalEnvironment(env);
  const mode = (env.NODE_ENV || '').trim() || '(unset)';

  if (!raw) {
    if (local) return LOCAL_DEV_FRONTEND_URL;
    throw new FrontendUrlConfigError(
      `FRONTEND_URL is not configured (NODE_ENV=${mode}). Set it to the deployed frontend URL, e.g. https://app.example.com.`,
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new FrontendUrlConfigError(
      'FRONTEND_URL is not a valid absolute URL (expected e.g. https://app.example.com).',
    );
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new FrontendUrlConfigError('FRONTEND_URL must use http or https.');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new FrontendUrlConfigError(
      'FRONTEND_URL must not contain credentials, a query string or a fragment.',
    );
  }
  if (!local && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new FrontendUrlConfigError(
      `FRONTEND_URL points to a local address but NODE_ENV=${mode}. Set it to the deployed frontend URL.`,
    );
  }

  const path = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${path}`;
}

/** Builds `${base}/${path}?query` with every query value URL-encoded. */
export function buildFrontendUrl(
  path: string,
  query?: Record<string, string>,
  env: Env = process.env,
): string {
  const base = resolveFrontendBaseUrl(env);
  const cleanPath = path.replace(/^\/+/, '');
  let url = cleanPath ? `${base}/${cleanPath}` : base;
  if (query && Object.keys(query).length) {
    url += `?${new URLSearchParams(query).toString()}`;
  }
  return url;
}
