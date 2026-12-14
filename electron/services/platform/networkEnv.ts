import fs from 'node:fs';

export interface NetworkSettings {
  proxyUrl?: string;
  proxyUsername?: string;
  proxyPassword?: string;
  proxyBypass?: string;
  customCaPath?: string;
}

const PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks5:', 'socks5h:']);

/**
 * Builds the proxy URL exported to scanner child processes. Returns null when
 * the configured value is empty or invalid so a broken setting cannot silently
 * redirect traffic somewhere unintended.
 */
export function buildProxyUrl(settings: NetworkSettings): string | null {
  const raw = settings.proxyUrl?.trim();
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (!PROXY_PROTOCOLS.has(parsed.protocol)) return null;
  if (parsed.username || parsed.password) return null;
  const username = settings.proxyUsername?.trim();
  if (username) {
    parsed.username = username;
    if (settings.proxyPassword) parsed.password = settings.proxyPassword;
  }
  return parsed.toString();
}

function defaultFileExists(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Injects proxy and CA trust environment variables honored by the bundled
 * engines (Go, Python requests, Node, curl, Git). Values are inherited by the
 * scanner process only; the renderer never receives the proxy password.
 */
export function buildNetworkEnvironment(
  settings: NetworkSettings,
  baseEnv: NodeJS.ProcessEnv = process.env,
  fileExists: (filePath: string) => boolean = defaultFileExists
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };

  const proxy = buildProxyUrl(settings);
  if (proxy) {
    env.HTTP_PROXY = proxy;
    env.HTTPS_PROXY = proxy;
    env.ALL_PROXY = proxy;
    env.http_proxy = proxy;
    env.https_proxy = proxy;
    env.all_proxy = proxy;
    const bypass = settings.proxyBypass?.trim();
    if (bypass) {
      env.NO_PROXY = bypass;
      env.no_proxy = bypass;
    }
  }

  const caPath = settings.customCaPath?.trim();
  if (caPath && fileExists(caPath)) {
    env.SSL_CERT_FILE = caPath;
    env.REQUESTS_CA_BUNDLE = caPath;
    env.CURL_CA_BUNDLE = caPath;
    env.NODE_EXTRA_CA_CERTS = caPath;
    env.GIT_SSL_CAINFO = caPath;
  }

  return env;
}
