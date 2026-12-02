import { AsyncLocalStorage } from 'async_hooks';

/**
 * Single source of truth for the public frontend (SPA) base URL used in every
 * link the backend hands to users — invitation / password-setup emails,
 * sign-in links, shareable links, etc.
 *
 * Resolution order:
 *   1. FRONTEND_URL env var, when set (recommended for every deployment).
 *   2. The Origin (or Referer) of the HTTP request that triggered the email —
 *      i.e. the frontend the admin is using. Lets a deployment work without
 *      FRONTEND_URL, since admins act from the deployed frontend.
 *   3. http://localhost:3000, ONLY when NODE_ENV is development/test.
 *
 * Rules:
 *   - Trailing slashes are stripped so `${base}/path` never produces `//path`.
 *   - Only absolute http(s) URLs without query, hash or credentials are accepted.
 *   - Outside development/test a loopback (localhost) URL is rejected, and if
 *     nothing valid is found FrontendUrlConfigError is thrown — so no email is
 *     ever sent with a localhost link from a deployed server.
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

// ---------------------------------------------------------------------------
// Per-request origin (set by requestOriginMiddleware in main.ts)
// ---------------------------------------------------------------------------

const requestOriginStore = new AsyncLocalStorage<{ origin?: string }>();

function originFromHeaders(
  headers: Record<string, unknown>,
): string | undefined {
  const origin = headers['origin'];
  if (typeof origin === 'string' && origin && origin !== 'null') return origin;
  const referer = headers['referer'];
  if (typeof referer === 'string' && referer) {
    try {
      return new URL(referer).origin;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Express middleware: remembers the calling frontend's origin for this request. */
export function requestOriginMiddleware(
  req: { headers: Record<string, unknown> },
  _res: unknown,
  next: () => void,
): void {
  requestOriginStore.run({ origin: originFromHeaders(req.headers) }, next);
}

/** Runs `fn` as if inside a request from `origin` (used by tests). */
export function runWithRequestOrigin<T>(
  origin: string | undefined,
  fn: () => T,
): T {
  return requestOriginStore.run({ origin }, fn);
}

export function currentRequestOrigin(): string | undefined {
  return requestOriginStore.getStore()?.origin;
}

// ---------------------------------------------------------------------------

export function isLocalEnvironment(env: Env = process.env): boolean {
  const mode = (env.NODE_ENV || '').trim().toLowerCase();
  return LOCAL_MODES.has(mode);
}

function normalizeBaseUrl(
  raw: string,
  label: string,
  local: boolean,
  mode: string,
): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new FrontendUrlConfigError(
      `${label} is not a valid absolute URL (expected e.g. https://app.example.com).`,
    );
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new FrontendUrlConfigError(`${label} must use http or https.`);
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new FrontendUrlConfigError(
      `${label} must not contain credentials, a query string or a fragment.`,
    );
  }
  if (!local && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new FrontendUrlConfigError(
      `${label} points to a local address but NODE_ENV=${mode}. Use the deployed frontend.`,
    );
  }

  const path = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${path}`;
}

/**
 * Returns the normalized frontend base URL (no trailing slash) or throws
 * FrontendUrlConfigError when none valid is available for this environment.
 */
export function resolveFrontendBaseUrl(
  env: Env = process.env,
  requestOrigin: string | undefined = currentRequestOrigin(),
): string {
  const raw = (env.FRONTEND_URL || '').trim();
  const local = isLocalEnvironment(env);
  const mode = (env.NODE_ENV || '').trim() || '(unset)';

  if (raw) return normalizeBaseUrl(raw, 'FRONTEND_URL', local, mode);

  const origin = (requestOrigin || '').trim();
  if (origin) return normalizeBaseUrl(origin, 'Request origin', local, mode);

  if (local) return LOCAL_DEV_FRONTEND_URL;
  throw new FrontendUrlConfigError(
    `FRONTEND_URL is not configured (NODE_ENV=${mode}) and the request has no Origin header. Set FRONTEND_URL to the deployed frontend URL, e.g. https://app.example.com.`,
  );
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
