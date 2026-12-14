import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Bundled fallback content discovery list. FFUF previously defaulted to a
 * machine-specific path that rarely existed and silently produced zero work.
 */
export const DEFAULT_CONTENT_PATHS = [
  'admin', 'administrator', 'login', 'logout', 'register', 'signup', 'signin',
  'dashboard', 'api', 'api/v1', 'api/v2', 'graphql', 'swagger', 'swagger-ui',
  'swagger.json', 'openapi.json', 'api-docs', 'docs', 'redoc', 'health',
  'healthz', 'status', 'metrics', 'debug', 'test', 'dev', 'staging', 'backup',
  'backups', 'config', '.env', '.git/HEAD', '.git/config', 'phpinfo.php',
  'info.php', 'server-status', 'robots.txt', 'sitemap.xml', '.well-known/security.txt',
  'uploads', 'upload', 'files', 'images', 'assets', 'static', 'media', 'css', 'js',
  'includes', 'inc', 'src', 'lib', 'vendor', 'node_modules', 'wp-admin',
  'wp-login.php', 'wp-config.php', 'wp-content', 'wp-includes', 'xmlrpc.php',
  'cgi-bin', 'phpmyadmin', 'pma', 'mysql', 'database', 'db', 'sql', 'shell',
  'cmd', 'console', 'actuator', 'actuator/health', 'actuator/env', 'jolokia',
  'adminer', 'admin/login', 'user', 'users', 'account', 'profile', 'settings',
  'password', 'reset', 'forgot-password', 'auth', 'oauth', 'token', 'keys',
  'private', 'secret', 'secrets', 'internal', 'tmp', 'temp', 'cache', 'logs',
  'log', 'error', 'errors', 'trace', 'monitor', 'monitoring', 'jenkins',
  'gitlab', 'grafana', 'kibana', 'portainer', 'phpinfo', 'test.php', 'info',
  'version', 'README.md', 'CHANGELOG.md', 'composer.json', 'package.json',
  'package-lock.json', 'yarn.lock', 'Dockerfile', 'docker-compose.yml', 'Makefile',
  '.htaccess', '.htpasswd', 'web.config', 'crossdomain.xml',
  'clientaccesspolicy.xml', 'favicon.ico', '404', '403', '500', 'maintenance',
  'coming-soon', 'beta', 'demo', 'examples', 'sample', 'storage', 'data',
  'export', 'import', 'download', 'downloads', 'report', 'reports', 'invoice',
  'invoices', 'payment', 'payments', 'checkout', 'cart', 'orders', 'products',
  'catalog', 'search', 'feed', 'rss', 'atom', 'newsletter', 'subscribe',
  'contact', 'about', 'team', 'careers', 'blog', 'news', 'press', 'faq',
  'help', 'support'
];

export const MIN_WORDLIST_ENTRIES = 8;
export const MAX_WORDLIST_BYTES = 20 * 1024 * 1024;
export const BUILTIN_WORDLIST_NAME = 'common.txt';

export interface WordlistInspection {
  entries: number;
  bytes: number;
  usable: boolean;
  problem?: string;
}

export function wordlistsDir(): string {
  return path.join(os.homedir(), 'Documents', 'SecOpsScans', 'wordlists');
}

function countEntries(text: string): number {
  return text.split(/\r?\n/).filter(line => {
    const entry = line.trim();
    return entry.length > 0 && !entry.startsWith('#');
  }).length;
}

export function inspectWordlist(filePath: string): WordlistInspection {
  try {
    if (!fs.existsSync(filePath)) return { entries: 0, bytes: 0, usable: false, problem: 'File does not exist.' };
    const stats = fs.statSync(filePath);
    if (!stats.isFile()) return { entries: 0, bytes: 0, usable: false, problem: 'Not a regular file.' };
    if (stats.size === 0) return { entries: 0, bytes: 0, usable: false, problem: 'File is empty.' };
    if (stats.size > MAX_WORDLIST_BYTES) {
      return { entries: 0, bytes: stats.size, usable: false, problem: 'File exceeds the 20 MB wordlist limit.' };
    }

    const buffer = fs.readFileSync(filePath);
    if (buffer.length >= 2) {
      const hasUtf16Bom = (buffer[0] === 0xFF && buffer[1] === 0xFE) || (buffer[0] === 0xFE && buffer[1] === 0xFF);
      if (hasUtf16Bom) {
        return { entries: 0, bytes: stats.size, usable: false, problem: 'UTF-16 wordlists are not supported. Save the file as UTF-8.' };
      }
    }
    // NUL bytes indicate UTF-16/UTF-32 or a binary file, which FFUF cannot consume as UTF-8 paths.
    if (buffer.includes(0)) {
      return { entries: 0, bytes: stats.size, usable: false, problem: 'Binary content detected. Use a plain UTF-8 text wordlist.' };
    }

    const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
    if (text.includes('\uFFFD')) {
      return { entries: 0, bytes: stats.size, usable: false, problem: 'Invalid UTF-8 byte sequence detected.' };
    }

    const entries = countEntries(text);
    if (entries < MIN_WORDLIST_ENTRIES) {
      return {
        entries,
        bytes: stats.size,
        usable: false,
        problem: `Only ${entries} usable entries found; at least ${MIN_WORDLIST_ENTRIES} are required.`
      };
    }
    return { entries, bytes: stats.size, usable: true };
  } catch {
    return { entries: 0, bytes: 0, usable: false, problem: 'File could not be read.' };
  }
}

export function isUsableWordlist(filePath: string): boolean {
  return inspectWordlist(filePath).usable;
}

export function ensureBuiltinWordlist(): string | null {
  const dir = wordlistsDir();
  const file = path.join(dir, BUILTIN_WORDLIST_NAME);
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (!isUsableWordlist(file)) {
      fs.writeFileSync(file, `${DEFAULT_CONTENT_PATHS.join('\n')}\n`, 'utf8');
    }
    return isUsableWordlist(file) ? file : null;
  } catch {
    return null;
  }
}

export function resolveWordlist(configuredPath?: string): string | null {
  const configured = (configuredPath || '').trim();
  if (configured) {
    const resolved = path.resolve(process.cwd(), configured);
    if (isUsableWordlist(resolved)) return resolved;
  }

  return ensureBuiltinWordlist();
}
