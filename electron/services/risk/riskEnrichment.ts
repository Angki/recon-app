import { dbService } from '../database';
import { logger } from '../logger';

export const EPSS_ENDPOINT = 'https://api.first.org/data/v1/epss';
export const KEV_ENDPOINT = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json';
export const ENRICHMENT_STALE_HOURS = 24;
export const MAX_REFRESH_CVES = 1_000;
export const EPSS_BATCH_SIZE = 100;

const FETCH_TIMEOUT_MS = 15_000;
const CVE_PATTERN = /^CVE-\d{4}-\d{4,}$/i;
const CVE_SEARCH_PATTERN = /CVE-\d{4}-\d{4,}/gi;

export interface CveEnrichment {
  cveId: string;
  epssScore: number | null;
  epssPercentile: number | null;
  epssUpdatedAt: string | null;
  kev: boolean;
  kevDueDate: string | null;
  kevVendor: string | null;
  kevProduct: string | null;
  kevName: string | null;
  kevRansomware: boolean | null;
  kevCatalogVersion: string | null;
  fetchedAt: string;
}

export interface EpssEntry {
  cveId: string;
  score: number;
  percentile: number;
  updatedAt: string | null;
}

export interface KevEntry {
  cveId: string;
  dueDate: string | null;
  vendor: string | null;
  product: string | null;
  name: string | null;
  ransomware: boolean | null;
}

export interface KevCatalog {
  version: string | null;
  dateReleased: string | null;
  entries: Map<string, KevEntry>;
}

export interface EnrichmentStatus {
  cachedCves: number;
  kevCves: number;
  epssFetchedAt: string | null;
  kevFetchedAt: string | null;
  kevCatalogVersion: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  stale: boolean;
  staleAfterHours: number;
}

export interface EnrichmentRefreshResult {
  success: boolean;
  requested: number;
  updated: number;
  epssCount: number;
  kevCount: number;
  error?: string;
  warnings: string[];
  status: EnrichmentStatus;
}

export interface CveEnrichmentRepository {
  getMeta(key: string): string | null;
  setMeta(key: string, value: string | null): void;
  getMany(cveIds: string[]): CveEnrichment[];
  upsertAll(rows: CveEnrichment[]): void;
  stats(): { cachedCves: number; kevCves: number };
}

type FetchLike = (
  url: string,
  init: { signal?: AbortSignal; headers?: Record<string, string> }
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

interface RiskEnrichmentDeps {
  repository: CveEnrichmentRepository;
  fetch: FetchLike;
  now: () => number;
  logWarn: (message: string) => void;
}

export function normalizeCveIds(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    const cve = String(value || '').trim().toUpperCase();
    if (!CVE_PATTERN.test(cve)) continue;
    seen.add(cve);
  }
  return Array.from(seen);
}

export function extractCveIds(finding: Record<string, unknown>): string[] {
  const explicit = normalizeCveIds([
    finding.cveId as string | undefined,
    finding.cve as string | undefined,
    finding.cve_id as string | undefined
  ]);
  const haystack = [finding.id, finding.name, finding.description]
    .map(value => (typeof value === 'string' ? value : ''))
    .join('\n');
  const matches = haystack.match(CVE_SEARCH_PATTERN) || [];
  return normalizeCveIds([...explicit, ...matches]);
}

export function parseEpssResponse(raw: unknown): EpssEntry[] {
  const data = (raw as { data?: unknown })?.data;
  if (!Array.isArray(data)) throw new Error('EPSS response did not contain a data array.');
  const entries: EpssEntry[] = [];
  for (const item of data) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const cveId = String(record.cve || '').trim().toUpperCase();
    if (!CVE_PATTERN.test(cveId)) continue;
    const score = Number(record.epss);
    const percentile = Number(record.percentile);
    if (!Number.isFinite(score) || score < 0 || score > 1) continue;
    if (!Number.isFinite(percentile) || percentile < 0 || percentile > 1) continue;
    entries.push({
      cveId,
      score,
      percentile,
      updatedAt: typeof record.date === 'string' ? record.date : null
    });
  }
  return entries;
}

export function parseKevCatalog(raw: unknown): KevCatalog {
  const payload = raw as { vulnerabilities?: unknown; catalogVersion?: unknown; dateReleased?: unknown };
  if (!Array.isArray(payload?.vulnerabilities)) throw new Error('KEV catalog did not contain a vulnerabilities array.');
  const entries = new Map<string, KevEntry>();
  for (const item of payload.vulnerabilities) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const cveId = String(record.cveID || '').trim().toUpperCase();
    if (!CVE_PATTERN.test(cveId)) continue;
    const ransomware = String(record.knownRansomwareCampaignUse || '').toLowerCase();
    entries.set(cveId, {
      cveId,
      dueDate: typeof record.dueDate === 'string' ? record.dueDate : null,
      vendor: typeof record.vendorProject === 'string' ? record.vendorProject : null,
      product: typeof record.product === 'string' ? record.product : null,
      name: typeof record.vulnerabilityName === 'string' ? record.vulnerabilityName : null,
      ransomware: ransomware ? ransomware === 'known' : null
    });
  }
  return {
    version: typeof payload.catalogVersion === 'string' ? payload.catalogVersion : null,
    dateReleased: typeof payload.dateReleased === 'string' ? payload.dateReleased : null,
    entries
  };
}

function toEnrichment(row: Record<string, unknown>): CveEnrichment {
  return {
    cveId: String(row.cveId),
    epssScore: row.epssScore === null || row.epssScore === undefined ? null : Number(row.epssScore),
    epssPercentile: row.epssPercentile === null || row.epssPercentile === undefined ? null : Number(row.epssPercentile),
    epssUpdatedAt: row.epssUpdatedAt ? String(row.epssUpdatedAt) : null,
    kev: Number(row.kev) === 1,
    kevDueDate: row.kevDueDate ? String(row.kevDueDate) : null,
    kevVendor: row.kevVendor ? String(row.kevVendor) : null,
    kevProduct: row.kevProduct ? String(row.kevProduct) : null,
    kevName: row.kevName ? String(row.kevName) : null,
    kevRansomware: row.kevRansomware === null || row.kevRansomware === undefined ? null : Number(row.kevRansomware) === 1,
    kevCatalogVersion: row.kevCatalogVersion ? String(row.kevCatalogVersion) : null,
    fetchedAt: String(row.fetchedAt)
  };
}

export class DatabaseEnrichmentRepository implements CveEnrichmentRepository {
  getMeta(key: string): string | null {
    const row = dbService.getRawDatabase().prepare('SELECT value FROM enrichment_meta WHERE key = ?').get(key) as { value: string | null } | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string | null): void {
    dbService.getRawDatabase().prepare(`
      INSERT INTO enrichment_meta (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, value);
  }

  getMany(cveIds: string[]): CveEnrichment[] {
    const db = dbService.getRawDatabase();
    const rows: CveEnrichment[] = [];
    for (let index = 0; index < cveIds.length; index += 400) {
      const chunk = cveIds.slice(index, index + 400);
      if (chunk.length === 0) continue;
      const placeholders = chunk.map(() => '?').join(',');
      const result = db.prepare(`SELECT * FROM cve_enrichment WHERE cveId IN (${placeholders})`).all(...chunk) as Array<Record<string, unknown>>;
      rows.push(...result.map(toEnrichment));
    }
    return rows;
  }

  upsertAll(rows: CveEnrichment[]): void {
    if (rows.length === 0) return;
    const db = dbService.getRawDatabase();
    const statement = db.prepare(`
      INSERT INTO cve_enrichment (
        cveId, epssScore, epssPercentile, epssUpdatedAt, kev, kevDueDate,
        kevVendor, kevProduct, kevName, kevRansomware, kevCatalogVersion, fetchedAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(cveId) DO UPDATE SET
        epssScore = excluded.epssScore,
        epssPercentile = excluded.epssPercentile,
        epssUpdatedAt = excluded.epssUpdatedAt,
        kev = excluded.kev,
        kevDueDate = excluded.kevDueDate,
        kevVendor = excluded.kevVendor,
        kevProduct = excluded.kevProduct,
        kevName = excluded.kevName,
        kevRansomware = excluded.kevRansomware,
        kevCatalogVersion = excluded.kevCatalogVersion,
        fetchedAt = excluded.fetchedAt
    `);
    const apply = db.transaction((entries: CveEnrichment[]) => {
      for (const entry of entries) {
        statement.run(
          entry.cveId,
          entry.epssScore,
          entry.epssPercentile,
          entry.epssUpdatedAt,
          entry.kev ? 1 : 0,
          entry.kevDueDate,
          entry.kevVendor,
          entry.kevProduct,
          entry.kevName,
          entry.kevRansomware === null ? null : entry.kevRansomware ? 1 : 0,
          entry.kevCatalogVersion,
          entry.fetchedAt
        );
      }
    });
    apply(rows);
  }

  stats(): { cachedCves: number; kevCves: number } {
    const row = dbService.getRawDatabase().prepare(
      'SELECT COUNT(*) AS cachedCves, COALESCE(SUM(kev), 0) AS kevCves FROM cve_enrichment'
    ).get() as { cachedCves: number; kevCves: number };
    return { cachedCves: Number(row.cachedCves), kevCves: Number(row.kevCves) };
  }
}

const defaultFetch: FetchLike = async (url, init) => {
  const response = await fetch(url, init as RequestInit);
  return {
    ok: response.ok,
    status: response.status,
    json: () => response.json() as Promise<unknown>
  };
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class RiskEnrichmentService {
  private readonly deps: RiskEnrichmentDeps;

  constructor(deps: Partial<RiskEnrichmentDeps> = {}) {
    this.deps = {
      repository: deps.repository ?? new DatabaseEnrichmentRepository(),
      fetch: deps.fetch ?? defaultFetch,
      now: deps.now ?? (() => Date.now()),
      logWarn: deps.logWarn ?? (message => logger.warn(message))
    };
  }

  getCached(cveIds: string[]): CveEnrichment[] {
    return this.deps.repository.getMany(normalizeCveIds(cveIds));
  }

  status(): EnrichmentStatus {
    const repository = this.deps.repository;
    const stats = repository.stats();
    const epssFetchedAt = repository.getMeta('epss.fetchedAt');
    const kevFetchedAt = repository.getMeta('kev.fetchedAt');
    const timestamps = [epssFetchedAt, kevFetchedAt]
      .map(value => (value ? Date.parse(value) : NaN))
      .filter(value => Number.isFinite(value));
    const newest = timestamps.length > 0 ? Math.max(...timestamps) : null;
    const stale = newest === null || this.deps.now() - newest > ENRICHMENT_STALE_HOURS * 3_600_000;
    return {
      cachedCves: stats.cachedCves,
      kevCves: stats.kevCves,
      epssFetchedAt,
      kevFetchedAt,
      kevCatalogVersion: repository.getMeta('kev.catalogVersion'),
      lastAttemptAt: repository.getMeta('lastAttemptAt'),
      lastError: repository.getMeta('lastError'),
      stale,
      staleAfterHours: ENRICHMENT_STALE_HOURS
    };
  }

  async refresh(cveIds: string[]): Promise<EnrichmentRefreshResult> {
    const requested = normalizeCveIds(cveIds).slice(0, MAX_REFRESH_CVES);
    const warnings: string[] = [];
    const errors: string[] = [];

    if (requested.length === 0) {
      return {
        success: true,
        requested: 0,
        updated: 0,
        epssCount: 0,
        kevCount: 0,
        warnings,
        status: this.status()
      };
    }

    const nowIso = new Date(this.deps.now()).toISOString();
    const existing = new Map(this.deps.repository.getMany(requested).map(entry => [entry.cveId, entry]));
    const epssEntries = new Map<string, EpssEntry>();
    const epssResolved = new Set<string>();
    let epssFetchedAt: string | null = null;

    for (let index = 0; index < requested.length; index += EPSS_BATCH_SIZE) {
      const batch = requested.slice(index, index + EPSS_BATCH_SIZE);
      try {
        const entries = await this.fetchEpss(batch);
        for (const entry of entries) epssEntries.set(entry.cveId, entry);
        for (const cve of batch) epssResolved.add(cve);
        epssFetchedAt = nowIso;
      } catch (error) {
        errors.push(`EPSS fetch failed: ${errorMessage(error)}`);
      }
    }

    let kevCatalog: KevCatalog | null = null;
    let kevFetchedAt: string | null = null;
    try {
      kevCatalog = await this.fetchKev();
      kevFetchedAt = nowIso;
    } catch (error) {
      errors.push(`KEV fetch failed: ${errorMessage(error)}`);
    }

    const rows: CveEnrichment[] = [];
    const kevCatalogVersion = kevCatalog ? kevCatalog.version : null;
    for (const cveId of requested) {
      const prior = existing.get(cveId);
      const epssKnown = epssResolved.has(cveId);
      const epss = epssEntries.get(cveId);
      const kevKnown = kevCatalog !== null;
      const kev = kevCatalog?.entries.get(cveId);
      if (!prior && !epssKnown && !kevKnown) continue;
      rows.push({
        cveId,
        epssScore: epssKnown ? epss?.score ?? null : prior?.epssScore ?? null,
        epssPercentile: epssKnown ? epss?.percentile ?? null : prior?.epssPercentile ?? null,
        epssUpdatedAt: epssKnown ? epss?.updatedAt ?? null : prior?.epssUpdatedAt ?? null,
        kev: kevKnown ? Boolean(kev) : prior?.kev ?? false,
        kevDueDate: kevKnown ? kev?.dueDate ?? null : prior?.kevDueDate ?? null,
        kevVendor: kevKnown ? kev?.vendor ?? null : prior?.kevVendor ?? null,
        kevProduct: kevKnown ? kev?.product ?? null : prior?.kevProduct ?? null,
        kevName: kevKnown ? kev?.name ?? null : prior?.kevName ?? null,
        kevRansomware: kevKnown ? kev?.ransomware ?? null : prior?.kevRansomware ?? null,
        kevCatalogVersion: kevKnown ? kevCatalogVersion : prior?.kevCatalogVersion ?? null,
        fetchedAt: nowIso
      });
    }

    if (rows.length > 0) this.deps.repository.upsertAll(rows);
    if (epssFetchedAt) this.deps.repository.setMeta('epss.fetchedAt', epssFetchedAt);
    if (kevFetchedAt) {
      this.deps.repository.setMeta('kev.fetchedAt', kevFetchedAt);
      this.deps.repository.setMeta('kev.catalogVersion', kevCatalog?.version ?? null);
      this.deps.repository.setMeta('kev.dateReleased', kevCatalog?.dateReleased ?? null);
    }
    this.deps.repository.setMeta('lastAttemptAt', nowIso);
    this.deps.repository.setMeta('lastError', errors.length > 0 ? errors.join(' | ').slice(0, 2_000) : null);
    for (const error of errors) this.deps.logWarn(error);

    let kevCount = 0;
    if (kevCatalog) {
      for (const cveId of requested) {
        if (kevCatalog.entries.has(cveId)) kevCount += 1;
      }
    }
    let epssCount = 0;
    for (const cveId of requested) {
      if (epssEntries.has(cveId)) epssCount += 1;
    }

    return {
      success: errors.length === 0,
      requested: requested.length,
      updated: rows.length,
      epssCount,
      kevCount,
      error: errors.length > 0 ? errors.join(' | ') : undefined,
      warnings,
      status: this.status()
    };
  }

  private async fetchEpss(batch: string[]): Promise<EpssEntry[]> {
    const url = `${EPSS_ENDPOINT}?cve=${encodeURIComponent(batch.join(','))}`;
    const response = await this.deps.fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: 'application/json' }
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return parseEpssResponse(await response.json());
  }

  private async fetchKev(): Promise<KevCatalog> {
    const response = await this.deps.fetch(KEV_ENDPOINT, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: 'application/json' }
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return parseKevCatalog(await response.json());
  }
}

export const riskEnrichmentService = new RiskEnrichmentService();
