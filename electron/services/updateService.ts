import { execFile } from 'child_process';
import { logger } from './logger';

const FEED_TIMEOUT_MS = 10_000;
const FEED_MAX_BYTES = 256 * 1024;
const FEED_MAX_REDIRECTS = 3;
const SIGNATURE_TIMEOUT_MS = 5_000;
const SIGNATURE_CACHE_MS = 5 * 60 * 1000;
const VERSION_PATTERN = /^\d+(?:\.\d+){0,3}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

export type SignatureStatus = 'SIGNED' | 'UNSIGNED' | 'UNKNOWN' | 'NOT_APPLICABLE';

export interface SignatureInfo {
  status: SignatureStatus;
  detail: string;
  signer?: string;
}

export interface RuntimeInfo {
  version: string;
  packaged: boolean;
  platform: NodeJS.Platform;
  arch: string;
  execPath: string;
}

export interface AppBuildInfo {
  version: string;
  packaged: boolean;
  platform: string;
  arch: string;
  signature: SignatureInfo;
  updateFeed: {
    configured: boolean;
    displayUrl: string | null;
  };
  updatePolicy: {
    automaticDownload: false;
    automaticInstall: false;
    description: string;
  };
  checkedAt: string;
}

export type UpdateCheckStatus = 'NOT_CONFIGURED' | 'UP_TO_DATE' | 'UPDATE_AVAILABLE' | 'FEED_UNAVAILABLE';

export interface UpdateMetadataFile {
  url: string;
  sha512?: string;
  size?: number;
}

export interface UpdateMetadata {
  version: string;
  path?: string;
  sha512?: string;
  releaseDate?: string;
  files: UpdateMetadataFile[];
}

export interface UpdateCheckResult {
  status: UpdateCheckStatus;
  currentVersion: string;
  latestVersion?: string;
  downloadUrl?: string;
  sha512?: string;
  size?: number;
  releaseDate?: string;
  feedUrl?: string;
  checkedAt: string;
  error?: string;
}

interface UpdateServiceOptions {
  getRuntimeInfo?: () => RuntimeInfo;
  fetchImpl?: typeof fetch;
  signatureChecker?: (execPath: string) => Promise<SignatureInfo>;
  now?: () => Date;
}

interface SignatureCacheEntry {
  key: string;
  at: number;
  value: SignatureInfo;
}

function isHttpUrl(url: URL): boolean {
  return url.protocol === 'http:' || url.protocol === 'https:';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function resolveFeedUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Update feed URL is not configured.');
  if (trimmed.length > 4096) throw new Error('Update feed URL is too long.');

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('Update feed URL must be a valid absolute URL.');
  }
  if (!isHttpUrl(url)) throw new Error('Update feed URL must use http or https.');
  if (url.username || url.password) throw new Error('Update feed URL must not embed credentials.');

  url.hash = '';
  if (!/\.ya?ml$/i.test(url.pathname)) {
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/latest.yml`;
  }
  return url.toString();
}

export function displayFeedUrl(raw: string): string {
  try {
    const url = new URL(resolveFeedUrl(raw));
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return 'invalid update feed URL';
  }
}

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === "'" && last === "'") || (first === '"' && last === '"')) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

/**
 * Minimal parser for electron-builder update metadata (`latest.yml`).
 * Deliberately supports only top-level scalar keys plus the `files:` list;
 * unknown sections are ignored so a malformed feed cannot smuggle data.
 */
export function parseLatestMetadata(text: string): UpdateMetadata {
  let version = '';
  let installerPath: string | undefined;
  let rootSha512: string | undefined;
  let releaseDate: string | undefined;
  const rawFiles: Array<Record<string, string>> = [];
  let section: 'none' | 'files' = 'none';
  let currentFile: Record<string, string> | null = null;

  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    const line = rawLine.trim();

    if (indent === 0) {
      currentFile = null;
      const separator = line.indexOf(':');
      if (separator <= 0) continue;
      const key = line.slice(0, separator).trim();
      const value = stripQuotes(line.slice(separator + 1));
      if (key === 'files') {
        section = 'files';
        continue;
      }
      section = 'none';
      if (key === 'version') version = value;
      else if (key === 'path') installerPath = value || undefined;
      else if (key === 'sha512') rootSha512 = value || undefined;
      else if (key === 'releaseDate') releaseDate = value || undefined;
      continue;
    }

    if (section !== 'files') continue;
    if (line.startsWith('- ')) {
      currentFile = {};
      rawFiles.push(currentFile);
      const rest = line.slice(2);
      const separator = rest.indexOf(':');
      if (separator > 0) {
        currentFile[rest.slice(0, separator).trim()] = stripQuotes(rest.slice(separator + 1));
      }
    } else if (currentFile) {
      const separator = line.indexOf(':');
      if (separator > 0) {
        currentFile[line.slice(0, separator).trim()] = stripQuotes(line.slice(separator + 1));
      }
    }
  }

  const normalizedVersion = version.replace(/^v/i, '');
  if (!normalizedVersion) throw new Error('Update feed is missing a version field.');
  if (!VERSION_PATTERN.test(normalizedVersion)) {
    throw new Error('Update feed version is not a valid semantic version.');
  }

  const normalizedFiles: UpdateMetadataFile[] = [];
  for (const rawFile of rawFiles) {
    const url = typeof rawFile.url === 'string' ? rawFile.url.trim() : '';
    if (!url) continue;
    const sizeValue = Number(rawFile.size);
    const file: UpdateMetadataFile = { url };
    if (typeof rawFile.sha512 === 'string' && rawFile.sha512.trim()) file.sha512 = rawFile.sha512.trim();
    if (Number.isSafeInteger(sizeValue) && sizeValue >= 0) file.size = sizeValue;
    normalizedFiles.push(file);
  }

  return {
    version: normalizedVersion,
    path: installerPath,
    sha512: rootSha512,
    releaseDate: releaseDate || undefined,
    files: normalizedFiles
  };
}

function parseVersion(input: string): { core: number[]; prerelease: string } | null {
  const value = input.trim().replace(/^v/i, '');
  if (!VERSION_PATTERN.test(value)) return null;
  const withoutBuild = value.split('+')[0];
  const dash = withoutBuild.indexOf('-');
  const corePart = dash === -1 ? withoutBuild : withoutBuild.slice(0, dash);
  const prerelease = dash === -1 ? '' : withoutBuild.slice(dash + 1);
  const core = corePart.split('.').map(Number);
  if (core.some(part => !Number.isSafeInteger(part) || part < 0)) return null;
  return { core, prerelease };
}

function comparePrerelease(left: string, right: string): number {
  if (!left && !right) return 0;
  if (!left) return 1;
  if (!right) return -1;
  const leftParts = left.split('.');
  const rightParts = right.split('.');
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const a = leftParts[index];
    const b = rightParts[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const aNumeric = /^\d+$/.test(a);
    const bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) {
      const diff = Number(a) - Number(b);
      if (diff !== 0) return diff < 0 ? -1 : 1;
    } else if (aNumeric !== bNumeric) {
      return aNumeric ? -1 : 1;
    } else {
      const diff = a.localeCompare(b);
      if (diff !== 0) return diff < 0 ? -1 : 1;
    }
  }
  return 0;
}

export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) throw new Error(`Cannot compare invalid version '${!a ? left : right}'.`);
  const length = Math.max(a.core.length, b.core.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (a.core[index] ?? 0) - (b.core[index] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return comparePrerelease(a.prerelease, b.prerelease);
}

async function readCappedBody(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error(`Update feed exceeds the ${Math.round(maxBytes / 1024)} KiB limit.`);
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* ignore */ }
      throw new Error(`Update feed exceeds the ${Math.round(maxBytes / 1024)} KiB limit.`);
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(merged);
}

async function fetchFeed(fetchImpl: typeof fetch, feedUrl: string): Promise<{ text: string; finalUrl: string }> {
  let currentUrl = feedUrl;

  for (let redirects = 0; redirects <= FEED_MAX_REDIRECTS; redirects += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FEED_TIMEOUT_MS);
    try {
      const response = await fetchImpl(currentUrl, {
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          accept: 'text/yaml, text/plain;q=0.9, */*;q=0.1',
          'user-agent': 'ReconApp-UpdateCheck/1.0'
        }
      });

      if (REDIRECT_STATUS.has(response.status)) {
        const location = response.headers.get('location');
        if (!location) {
          throw new Error(`Update feed returned HTTP ${response.status} without a Location header.`);
        }
        const nextUrl = new URL(location, currentUrl);
        if (!isHttpUrl(nextUrl) || nextUrl.username || nextUrl.password) {
          throw new Error('Update feed redirected to an unsupported URL.');
        }
        currentUrl = nextUrl.toString();
        continue;
      }

      if (!response.ok) {
        throw new Error(`Update feed returned HTTP ${response.status}.`);
      }

      const declaredLength = Number(response.headers.get('content-length') ?? '');
      if (Number.isFinite(declaredLength) && declaredLength > FEED_MAX_BYTES) {
        throw new Error(`Update feed exceeds the ${Math.round(FEED_MAX_BYTES / 1024)} KiB limit.`);
      }

      const text = await readCappedBody(response, FEED_MAX_BYTES);
      return { text, finalUrl: currentUrl };
    } catch (error) {
      if (error instanceof Error && (error.name === 'AbortError' || /aborted/i.test(error.message))) {
        throw new Error(`Update feed request timed out after ${FEED_TIMEOUT_MS / 1000} seconds.`, { cause: error });
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error('Update feed redirected too many times.');
}

function selectArtifact(metadata: UpdateMetadata, baseUrl: string): { downloadUrl?: string; sha512?: string; size?: number } {
  const candidates: Array<{ candidate: string; file?: UpdateMetadataFile }> = [];
  if (metadata.path) {
    candidates.push({ candidate: metadata.path, file: metadata.files.find(file => file.url === metadata.path) });
  }
  for (const file of metadata.files) {
    candidates.push({ candidate: file.url, file });
  }

  for (const item of candidates) {
    if (/\.blockmap$/i.test(item.candidate)) continue;
    let url: URL;
    try {
      url = new URL(item.candidate, baseUrl);
    } catch {
      continue;
    }
    if (!isHttpUrl(url) || url.username || url.password) continue;
    return {
      downloadUrl: url.toString(),
      sha512: item.file?.sha512 ?? metadata.sha512,
      size: item.file?.size
    };
  }

  return { sha512: metadata.sha512 };
}

export function parseAuthenticodeOutput(raw: string): SignatureInfo {
  try {
    const parsed = JSON.parse(raw.trim()) as { Status?: unknown; Subject?: unknown };
    const status = typeof parsed.Status === 'string' ? parsed.Status.trim() : '';
    const subject = typeof parsed.Subject === 'string' ? parsed.Subject.slice(0, 300) : undefined;
    if (status === 'Valid') {
      return { status: 'SIGNED', detail: 'Authenticode signature is valid.', signer: subject };
    }
    if (status === 'NotSigned') {
      return { status: 'UNSIGNED', detail: 'No Authenticode signature is present on this executable.' };
    }
    if (!status) {
      return { status: 'UNKNOWN', detail: 'Signature check returned no status.' };
    }
    return { status: 'UNKNOWN', detail: `Authenticode status: ${status.slice(0, 120)}.` };
  } catch {
    return { status: 'UNKNOWN', detail: 'Signature check returned unreadable output.' };
  }
}

function verifyWindowsSignature(execPath: string): Promise<SignatureInfo> {
  if (process.platform !== 'win32') {
    return Promise.resolve({
      status: 'NOT_APPLICABLE',
      detail: 'Signature verification is implemented for Windows release artifacts only.'
    });
  }

  const script = [
    '$ErrorActionPreference = "Stop"',
    '$sig = Get-AuthenticodeSignature -LiteralPath $env:RECON_EXEC_PATH',
    '$cert = $sig.SignerCertificate',
    '[pscustomobject]@{ Status = [string]$sig.Status; Subject = if ($cert) { [string]$cert.Subject } else { $null } } | ConvertTo-Json -Compress'
  ].join('; ');

  return new Promise(resolve => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        timeout: SIGNATURE_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 64 * 1024,
        env: { ...process.env, RECON_EXEC_PATH: execPath }
      },
      (error, stdout) => {
        if (error) {
          const timedOut = Boolean(error.killed || error.signal);
          resolve({
            status: 'UNKNOWN',
            detail: timedOut
              ? `Signature check timed out after ${SIGNATURE_TIMEOUT_MS / 1000} seconds.`
              : `Signature check failed: ${error.message.slice(0, 200)}`
          });
          return;
        }
        resolve(parseAuthenticodeOutput(stdout));
      }
    );
  });
}

function readRuntimeInfo(): RuntimeInfo {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as typeof import('electron');
    if (electron?.app && typeof electron.app.getVersion === 'function') {
      return {
        version: electron.app.getVersion(),
        packaged: Boolean(electron.app.isPackaged),
        platform: process.platform,
        arch: process.arch,
        execPath: process.execPath
      };
    }
  } catch {
    // Not running inside Electron (for example, isolated tests).
  }
  return {
    version: '1.0.0',
    packaged: false,
    platform: process.platform,
    arch: process.arch,
    execPath: process.execPath
  };
}

export class UpdateService {
  private readonly getRuntimeInfo: () => RuntimeInfo;
  private readonly fetchImpl: typeof fetch;
  private readonly signatureChecker: (execPath: string) => Promise<SignatureInfo>;
  private readonly now: () => Date;
  private signatureCache: SignatureCacheEntry | null = null;

  constructor(options: UpdateServiceOptions = {}) {
    this.getRuntimeInfo = options.getRuntimeInfo ?? readRuntimeInfo;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.signatureChecker = options.signatureChecker ?? verifyWindowsSignature;
    this.now = options.now ?? (() => new Date());
  }

  private async getSignature(execPath: string): Promise<SignatureInfo> {
    const now = Date.now();
    if (this.signatureCache && this.signatureCache.key === execPath && now - this.signatureCache.at < SIGNATURE_CACHE_MS) {
      return this.signatureCache.value;
    }

    let value: SignatureInfo;
    try {
      value = await this.signatureChecker(execPath);
    } catch (error) {
      value = { status: 'UNKNOWN', detail: `Signature check failed: ${errorMessage(error).slice(0, 200)}` };
    }
    this.signatureCache = { key: execPath, at: now, value };
    return value;
  }

  async getBuildInfo(rawFeedUrl: string): Promise<AppBuildInfo> {
    const runtime = this.getRuntimeInfo();
    let signature: SignatureInfo;
    if (!runtime.packaged) {
      signature = {
        status: 'NOT_APPLICABLE',
        detail: 'Unpackaged development build. Authenticode status applies to released installers.'
      };
    } else {
      signature = await this.getSignature(runtime.execPath);
    }

    const feedConfigured = Boolean(rawFeedUrl?.trim());
    return {
      version: runtime.version,
      packaged: runtime.packaged,
      platform: runtime.platform,
      arch: runtime.arch,
      signature,
      updateFeed: {
        configured: feedConfigured,
        displayUrl: feedConfigured ? displayFeedUrl(rawFeedUrl) : null
      },
      updatePolicy: {
        automaticDownload: false,
        automaticInstall: false,
        description: 'Update checks are manual and never download or execute installers.'
      },
      checkedAt: this.now().toISOString()
    };
  }

  async checkForUpdates(rawFeedUrl: string): Promise<UpdateCheckResult> {
    const currentVersion = this.getRuntimeInfo().version;
    const checkedAt = this.now().toISOString();
    const trimmed = rawFeedUrl?.trim() ?? '';

    if (!trimmed) {
      return { status: 'NOT_CONFIGURED', currentVersion, checkedAt };
    }

    let normalizedFeedUrl: string;
    try {
      normalizedFeedUrl = resolveFeedUrl(trimmed);
    } catch (error) {
      return {
        status: 'FEED_UNAVAILABLE',
        currentVersion,
        checkedAt,
        error: errorMessage(error)
      };
    }

    const safeFeedUrl = displayFeedUrl(normalizedFeedUrl);
    try {
      const { text, finalUrl } = await fetchFeed(this.fetchImpl, normalizedFeedUrl);
      const metadata = parseLatestMetadata(text);
      const comparison = compareVersions(metadata.version, currentVersion);

      if (comparison <= 0) {
        return {
          status: 'UP_TO_DATE',
          currentVersion,
          latestVersion: metadata.version,
          releaseDate: metadata.releaseDate,
          feedUrl: safeFeedUrl,
          checkedAt
        };
      }

      const artifact = selectArtifact(metadata, finalUrl);
      return {
        status: 'UPDATE_AVAILABLE',
        currentVersion,
        latestVersion: metadata.version,
        downloadUrl: artifact.downloadUrl,
        sha512: artifact.sha512,
        size: artifact.size,
        releaseDate: metadata.releaseDate,
        feedUrl: safeFeedUrl,
        checkedAt
      };
    } catch (error) {
      logger.warn(`Update feed check failed for ${safeFeedUrl}: ${errorMessage(error)}`, 'updates');
      return {
        status: 'FEED_UNAVAILABLE',
        currentVersion,
        feedUrl: safeFeedUrl,
        checkedAt,
        error: errorMessage(error)
      };
    }
  }
}

export const updateService = new UpdateService();
