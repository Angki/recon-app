import fs from 'node:fs';
import path from 'node:path';
import type { ScannerContext } from './scanners/types';
import { ScopeEnforcer, type EngagementScope } from './workspace/scopeEnforcement';

export const HOST_SOURCE_SCANNERS = new Set(['subfinder', 'alterx', 'dnsx', 'tlsx', 'httpx', 'naabu']);

const HOSTS_FILE = 'discovered_hosts.txt';
const ALTERX_CANDIDATES_FILE = 'alterx_candidates.txt';
const DNSX_TARGETS_FILE = 'dnsx_targets.txt';
const HOSTNAME_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function rootHost(target: string): string | null {
  try {
    const value = /^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? target : `https://${target}`;
    const host = new URL(value).hostname.toLowerCase().replace(/\.$/, '');
    return HOSTNAME_PATTERN.test(host) ? host : null;
  } catch {
    return null;
  }
}

function normalizeHost(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let candidate = value.trim().toLowerCase();
  if (!candidate) return null;

  if (candidate.includes('://')) {
    try {
      candidate = new URL(candidate).hostname.toLowerCase();
    } catch {
      return null;
    }
  } else {
    candidate = candidate.split('/')[0].split('?')[0].split('#')[0].replace(/:\d+$/, '');
  }

  candidate = candidate.replace(/\.$/, '');
  return HOSTNAME_PATTERN.test(candidate) ? candidate : null;
}

export function normalizeInScopeHosts(
  target: string,
  hosts: Iterable<unknown>,
  scope?: EngagementScope
): string[] {
  const root = rootHost(target);
  if (!root) return [];

  const allowlist = scope?.allowlistDomains?.filter(pattern => typeof pattern === 'string' && pattern.trim()) || [];
  const hostAllowed = (host: string) =>
    allowlist.length === 0 || allowlist.some(pattern => ScopeEnforcer.domainMatches(host, pattern));

  const scoped = new Set<string>();
  for (const value of hosts) {
    const host = normalizeHost(value);
    if (!host) continue;
    if (host !== root && !host.endsWith(`.${root}`)) continue;
    if (!hostAllowed(host)) continue;
    scoped.add(host);
  }
  if (hostAllowed(root)) scoped.add(root);
  return Array.from(scoped).sort();
}

function artifactHosts(ctx: ScannerContext): string[] {
  const file = ctx.scannerName === 'alterx' ? ctx.outputFile : ctx.jsonFile;
  const hosts: string[] = [];
  try {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return hosts;
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const data = JSON.parse(trimmed) as Record<string, unknown>;
        // Ignore unresolved DNS records (e.g. NXDOMAIN / SERVFAIL) from dnsx NDJSON output
        if (typeof data.status_code === 'string' && data.status_code.toUpperCase() !== 'NOERROR') continue;
        if (data.status_code_raw !== undefined && Number(data.status_code_raw) !== 0) continue;
        for (const value of [data.host, data.input, data.url, data.final_url]) {
          if (typeof value === 'string') hosts.push(value);
        }
      } catch {
        hosts.push(trimmed);
      }
    }
  } catch {
    // Host extraction is best-effort; the engine's own findings remain authoritative.
  }
  return hosts;
}

function hostsFilePath(ctx: ScannerContext): string {
  return path.join(ctx.outDir, HOSTS_FILE);
}

export function captureDiscoveredHosts(ctx: ScannerContext): string[] {
  const scope = ctx.config?.scope as EngagementScope | undefined;

  // Alterx emits unverified subdomain permutations; store them separately so
  // only DNS-resolved hosts populate discovered_hosts.txt for naabu/tlsx/httpx.
  if (ctx.scannerName === 'alterx') {
    const candidates = normalizeInScopeHosts(ctx.targetUrl || ctx.domain, [
      ctx.domain,
      ...artifactHosts(ctx)
    ], scope);
    try {
      fs.mkdirSync(ctx.outDir, { recursive: true });
      fs.writeFileSync(path.join(ctx.outDir, ALTERX_CANDIDATES_FILE), `${candidates.join('\n')}\n`, 'utf8');
    } catch {
      // Best-effort candidate export
    }
    return candidates;
  }

  const existing: string[] = [];
  try {
    if (fs.existsSync(hostsFilePath(ctx))) {
      existing.push(...fs.readFileSync(hostsFilePath(ctx), 'utf8').split(/\r?\n/));
    }
  } catch {
    // Start from the newly discovered hosts if the previous snapshot is unreadable.
  }

  const resolved = artifactHosts(ctx);
  // When dnsx resolves candidates (which already include existing passive hosts + alterx),
  // prune dead NXDOMAIN passive subdomains by replacing discovered_hosts.txt with DNS-verified hosts.
  const seedHosts = ctx.scannerName === 'dnsx' && resolved.length > 0
    ? [ctx.domain, ...resolved]
    : [...existing, ctx.domain, ...resolved];

  const hosts = normalizeInScopeHosts(ctx.targetUrl || ctx.domain, seedHosts, scope);

  try {
    fs.mkdirSync(ctx.outDir, { recursive: true });
    fs.writeFileSync(hostsFilePath(ctx), `${hosts.join('\n')}\n`, 'utf8');
  } catch {
    // Downstream engines fall back to their single-target arguments.
  }

  return hosts;
}

export function dnsxTargetFile(ctx: ScannerContext): string | null {
  const verifiedFile = discoveredHostsFile(ctx);
  const alterxFile = path.join(ctx.outDir, ALTERX_CANDIDATES_FILE);
  if (!fs.existsSync(alterxFile) || !fs.statSync(alterxFile).isFile()) {
    return verifiedFile;
  }
  try {
    const scope = ctx.config?.scope as EngagementScope | undefined;
    const verified = verifiedFile ? fs.readFileSync(verifiedFile, 'utf8').split(/\r?\n/) : [ctx.domain];
    const alterx = fs.readFileSync(alterxFile, 'utf8').split(/\r?\n/);
    const combined = normalizeInScopeHosts(ctx.targetUrl || ctx.domain, [...verified, ...alterx], scope);
    if (combined.length <= 1) return verifiedFile;
    const outPath = path.join(ctx.outDir, DNSX_TARGETS_FILE);
    fs.writeFileSync(outPath, `${combined.join('\n')}\n`, 'utf8');
    return outPath;
  } catch {
    return verifiedFile;
  }
}

export function discoveredHostsFile(ctx: ScannerContext): string | null {
  try {
    const file = hostsFilePath(ctx);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
    const scope = ctx.config?.scope as EngagementScope | undefined;
    const hosts = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(line => line.trim());
    const scoped = scope
      ? normalizeInScopeHosts(ctx.targetUrl || ctx.domain, hosts, scope)
      : hosts;
    if (scope) {
      // Downstream engines read this path directly; rewrite it so stale out-of-scope entries cannot leak through.
      fs.writeFileSync(file, `${scoped.join('\n')}\n`, 'utf8');
    }
    return scoped.length > 1 ? file : null;
  } catch {
    return null;
  }
}
