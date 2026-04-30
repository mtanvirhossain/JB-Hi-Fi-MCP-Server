import { getConfig } from './config.js';

const SAFE_LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

const responseCache = new Map<string, { expiresAt: number; value: unknown }>();
const inFlightRequests = new Map<string, Promise<unknown>>();
const hostRateBuckets = new Map<string, { tokens: number; updatedAtMs: number }>();

type SafeFetchOptions = {
  cacheTtlMs?: number;
  retryCount?: number;
  allowedPathPrefixes?: string[];
  allowedQueryParams?: string[];
  bypassCache?: boolean;
};

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Token-bucket rate limiting: tracks per-host request quotas, refilling at {ratePerSecond},
// allowing bursts up to {burst} size. Blocks requests when quota exhausted, waits until
// tokens are replenished (geometric backoff). Prevents overwhelming external APIs.
async function acquireRateToken(host: string, ratePerSecond: number, burst: number) {
  if (ratePerSecond <= 0 || burst <= 0) {
    return; // Rate limiting disabled if misconfigured
  }

  while (true) {
    const now = Date.now();
    // Initialize bucket for new host or retrieve existing bucket state
    const bucket = hostRateBuckets.get(host) ?? { tokens: burst, updatedAtMs: now };
    // Calculate elapsed time and replenish tokens based on rate (e.g., 8 tokens/sec)
    const elapsedSeconds = Math.max(0, (now - bucket.updatedAtMs) / 1000);
    const replenished = Math.min(burst, bucket.tokens + elapsedSeconds * ratePerSecond);

    // If we have at least 1 token, deduct it and allow the request
    if (replenished >= 1) {
      hostRateBuckets.set(host, {
        tokens: replenished - 1,
        updatedAtMs: now,
      });
      return;
    }

    // Save partial tokens and wait before retrying
    hostRateBuckets.set(host, {
      tokens: replenished,
      updatedAtMs: now,
    });

    // Calculate backoff: how long until next token available
    const waitMs = Math.max(10, Math.ceil(((1 - replenished) / ratePerSecond) * 1000));
    await sleep(waitMs);
  }
}

export function createAuditId() {
  return `audit_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

// Strips authentication tokens and sensitive credentials from log strings to prevent
// accidental exposure in error messages or debug output. Replaces Bearer tokens,
// Basic auth, API keys, and PAT values with *** placeholder.
export function maskSecrets(input: string) {
  return input
    .replace(/(authorization\s*:\s*bearer\s+)[^\s]+/gi, '$1***') // Bearer token
    .replace(/(authorization\s*:\s*basic\s+)[^\s]+/gi, '$1***') // Basic auth encoded
    .replace(/(token=)[^&\s]+/gi, '$1***') // Query param tokens
    .replace(/(api[_-]?token["'=:\s]+)[^\s,}]+/gi, '$1***') // API token keys
    .replace(/(pat["'=:\s]+)[^\s,}]+/gi, '$1***'); // Personal Access Token
}

export function sanitizeErrorMessage(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error);
  return maskSecrets(raw);
}

// Generates a unique cache key from request method, URL, and body. Used to detect
// duplicate or identical requests so cached responses can be reused without hitting
// external APIs again (within TTL window).
function buildCacheKey(url: URL, init: RequestInit) {
  return JSON.stringify({
    method: init.method ?? 'GET',
    url: url.toString(),
    body: typeof init.body === 'string' ? init.body : null,
  });
}

function getCachedValue<T>(cacheKey: string) {
  const cached = responseCache.get(cacheKey);
  if (!cached) {
    return undefined;
  }

  if (Date.now() > cached.expiresAt) {
    responseCache.delete(cacheKey);
    return undefined;
  }

  return cached.value as T;
}

function setCachedValue(cacheKey: string, value: unknown, ttlMs: number) {
  if (ttlMs <= 0) {
    return;
  }

  responseCache.set(cacheKey, {
    expiresAt: Date.now() + ttlMs,
    value,
  });
}

export function ensureAllowedUrl(url: URL, options?: { allowedPathPrefixes?: string[]; allowedQueryParams?: string[] }) {
  const config = getConfig();
  const host = url.host.toLowerCase();
  const protocol = url.protocol.toLowerCase();

  if (protocol !== 'https:' && !(config.allowInsecureHttp && SAFE_LOCAL_HOSTS.has(url.hostname.toLowerCase()))) {
    throw new Error(`Blocked non-HTTPS request to ${url.origin}`);
  }

  const exactMatch = config.allowedHosts.includes(host);
  const suffixMatch = config.allowedHosts.some((allowedHost) => host === allowedHost || host.endsWith(`.${allowedHost}`));

  if (!exactMatch && !suffixMatch) {
    throw new Error(`Blocked request to non-allowlisted host: ${host}`);
  }

  if (options?.allowedPathPrefixes?.length) {
    const matchedPath = options.allowedPathPrefixes.some((prefix) => url.pathname.startsWith(prefix));
    if (!matchedPath) {
      throw new Error(`Blocked request to non-allowlisted path: ${url.pathname}`);
    }
  }

  if (options?.allowedQueryParams?.length) {
    const disallowed = [...url.searchParams.keys()].filter((key) => !options.allowedQueryParams?.includes(key));
    if (disallowed.length > 0) {
      throw new Error(`Blocked request with unsupported query params: ${disallowed.join(', ')}`);
    }
  }
}

export function ensureScopedQuery(query: string, kind: 'jql' | 'wiql') {
  const config = getConfig();
  if (config.allowBroadQueries) {
    return;
  }

  const normalized = query.trim().toLowerCase();
  if (normalized.length < 12) {
    throw new Error(`${kind.toUpperCase()} query is too broad. Add more scope before executing it.`);
  }

  const jiraScopeSignals = ['project', 'fixversion', 'sprint', 'status', 'assignee', 'labels', 'component', 'epic link', 'parent', 'key', 'created', 'updated'];
  const wiqlScopeSignals = ['where', 'teamproject', 'iterationpath', 'areapath', 'state', 'assignedto', 'workitemtype', 'changeddate'];
  const signals = kind === 'jql' ? jiraScopeSignals : wiqlScopeSignals;

  if (!signals.some((signal) => normalized.includes(signal))) {
    throw new Error(`${kind.toUpperCase()} query is too broad. Include project, scope, status, date, or ownership filters.`);
  }
}

export async function safeJsonFetch<T>(url: URL, init: RequestInit, purpose: string, options: SafeFetchOptions = {}): Promise<T> {
  const config = getConfig();
  ensureAllowedUrl(url, {
    allowedPathPrefixes: options.allowedPathPrefixes,
    allowedQueryParams: options.allowedQueryParams,
  });

  const auditId = createAuditId();
  const cacheKey = buildCacheKey(url, init);
  const ttlMs = options.cacheTtlMs ?? config.cacheTtlMs;

  if (!options.bypassCache) {
    const cached = getCachedValue<T>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const inFlight = inFlightRequests.get(cacheKey);
    if (inFlight) {
      return inFlight as Promise<T>;
    }
  }

  const requestPromise = (async () => {
    const retryCount = options.retryCount ?? config.httpRetryCount;

    for (let attempt = 0; attempt <= retryCount; attempt += 1) {
      try {
        await acquireRateToken(url.host.toLowerCase(), config.httpRateLimitPerSecond, config.httpRateLimitBurst);

        const response = await fetch(url, {
          ...init,
          signal: AbortSignal.timeout(config.httpTimeoutMs),
          headers: {
            Accept: 'application/json',
            'User-Agent': 'jb-release-ops-mcp/0.1.0',
            ...(init.headers ?? {}),
          },
        });

        if (!response.ok) {
          const body = maskSecrets(await response.text().catch(() => ''));
          if (RETRYABLE_STATUSES.has(response.status) && attempt < retryCount) {
            await sleep(config.httpRetryBaseMs * (attempt + 1));
            continue;
          }

          throw new Error(`${purpose} failed with ${response.status} ${response.statusText}: ${body.slice(0, 500)} [${auditId}]`);
        }

        const json = (await response.json()) as T;
        if (!options.bypassCache) {
          setCachedValue(cacheKey, json, ttlMs);
        }
        return json;
      } catch (error) {
        if (attempt < retryCount) {
          await sleep(config.httpRetryBaseMs * (attempt + 1));
          continue;
        }

        throw new Error(`${purpose} failed: ${sanitizeErrorMessage(error)} [${auditId}]`);
      }
    }

    throw new Error(`${purpose} failed unexpectedly [${auditId}]`);
  })();

  if (!options.bypassCache) {
    inFlightRequests.set(cacheKey, requestPromise);
  }

  try {
    return await requestPromise;
  } finally {
    inFlightRequests.delete(cacheKey);
  }
}

export function ensureConfigured<T>(value: T | undefined, message: string): T {
  if (!value) {
    throw new Error(message);
  }

  return value;
}

export function basicAuthHeader(username: string, password: string) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

export function patAuthHeader(token: string) {
  return `Basic ${Buffer.from(`:${token}`).toString('base64')}`;
}
