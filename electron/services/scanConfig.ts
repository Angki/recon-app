const SENSITIVE_CONFIG_KEYS = new Set([
  'resolvedauthheader',
  'token',
  'authtoken',
  'accesstoken',
  'password',
  'apikey',
  'secret',
  'cookies',
  'cookie'
]);

/** Parse a resolved auth profile header into a single request header map entry. */
export function parseAuthHeader(raw: unknown): Record<string, string> {
  if (typeof raw !== 'string') return {};
  const header = raw.trim();
  if (!header) return {};
  const separator = header.indexOf(':');
  if (separator > 0 && /^[A-Za-z0-9-]+$/.test(header.slice(0, separator).trim())) {
    return { [header.slice(0, separator).trim()]: header.slice(separator + 1).trim() };
  }
  return { Authorization: header };
}

/**
 * Drop credentials before scan config is written to SQLite or scan_metadata.json.
 * Auth headers stay in memory for the lifetime of the scan only.
 */
export function sanitizeConfigForPersistence(config?: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = { ...(config || {}) };
  for (const key of Object.keys(sanitized)) {
    if (SENSITIVE_CONFIG_KEYS.has(key.toLowerCase())) delete sanitized[key];
  }
  return sanitized;
}
