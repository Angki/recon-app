import { dbService } from '../database';
import {
  extractCveIds,
  normalizeCveIds,
  riskEnrichmentService,
  type CveEnrichment,
  type EnrichmentStatus
} from './riskEnrichment';

export const HIGH_EPSS_THRESHOLD = 0.1;
export const KEV_DUE_SOON_DAYS = 30;
const ACTIVE_STATUSES = ['RUNNING', 'QUEUED', 'VALIDATING', 'PARSING'];
const DEFAULT_TREND_LIMIT = 15;
const MAX_TREND_LIMIT = 30;

export interface RiskScanRecord {
  scanId: string;
  target: string;
  status: string;
  startTime: string;
  endTime?: string | null;
}

export interface RiskSeverityCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
  info: number;
  total: number;
}

export interface RiskExploitMetrics {
  uniqueCves: number;
  enrichedCves: number;
  scoredCves: number;
  kevCves: number;
  kevFindings: number;
  highEpssFindings: number;
  kevDueSoonFindings: number;
  maxEpss: number | null;
  avgEpss: number | null;
}

export interface RiskTrendPoint {
  scanId: string;
  target: string;
  status: string;
  startTime: string;
  endTime: string | null;
  coverage: 'FULL' | 'PARTIAL' | 'NONE';
  counts: RiskSeverityCounts;
  riskScore: number;
  exploit: RiskExploitMetrics;
}

export interface RiskCveRow {
  cveId: string;
  count: number;
  severity: string;
  sampleFinding: string;
  scanner: string;
  epssScore: number | null;
  epssPercentile: number | null;
  kev: boolean;
  kevDueDate: string | null;
  kevName: string | null;
  kevRansomware: boolean | null;
}

export interface RiskTrendResult {
  target: string | null;
  targets: string[];
  points: RiskTrendPoint[];
  latestCves: RiskCveRow[];
  enrichment: {
    status: EnrichmentStatus;
    requestedCves: number;
    missingCves: number;
    highEpssThreshold: number;
  };
  generatedAt: string;
}

export interface RiskTrendOptions {
  target?: string;
  limit?: number;
}

export interface RiskTrendDeps {
  listTargets(limit: number): string[];
  listScans(target: string, limit: number): RiskScanRecord[];
  listRecentScans(limit: number): RiskScanRecord[];
  getFindings(scanId: string): Record<string, unknown>[];
  getEnrichments(cveIds: string[]): CveEnrichment[];
  enrichmentStatus(): EnrichmentStatus;
  now(): number;
}

const ACTIVE_PLACEHOLDERS = ACTIVE_STATUSES.map(() => '?').join(',');

function mapScanRow(row: Record<string, unknown>): RiskScanRecord {
  return {
    scanId: String(row.scanId),
    target: String(row.target || ''),
    status: String(row.status || ''),
    startTime: String(row.startTime || ''),
    endTime: row.endTime ? String(row.endTime) : null
  };
}

function defaultDeps(): RiskTrendDeps {
  return {
    listTargets(limit) {
      const rows = dbService.getRawDatabase().prepare(`
        SELECT target, MAX(startTime) AS latest
        FROM scans
        WHERE status NOT IN (${ACTIVE_PLACEHOLDERS})
        GROUP BY lower(target)
        ORDER BY latest DESC
        LIMIT ?
      `).all(...ACTIVE_STATUSES, limit) as Array<Record<string, unknown>>;
      return rows.map(row => String(row.target || '')).filter(Boolean);
    },
    listScans(target, limit) {
      const rows = dbService.getRawDatabase().prepare(`
        SELECT scanId, target, status, startTime, endTime
        FROM scans
        WHERE lower(target) = lower(?) AND status NOT IN (${ACTIVE_PLACEHOLDERS})
        ORDER BY startTime DESC
        LIMIT ?
      `).all(target, ...ACTIVE_STATUSES, limit) as Array<Record<string, unknown>>;
      return rows.map(mapScanRow);
    },
    listRecentScans(limit) {
      const rows = dbService.getRawDatabase().prepare(`
        SELECT scanId, target, status, startTime, endTime
        FROM scans
        WHERE status NOT IN (${ACTIVE_PLACEHOLDERS})
        ORDER BY startTime DESC
        LIMIT ?
      `).all(...ACTIVE_STATUSES, limit) as Array<Record<string, unknown>>;
      return rows.map(mapScanRow);
    },
    getFindings(scanId) {
      return dbService.getFindings(scanId) as Record<string, unknown>[];
    },
    getEnrichments(cveIds) {
      return riskEnrichmentService.getCached(cveIds);
    },
    enrichmentStatus() {
      return riskEnrichmentService.status();
    },
    now: () => Date.now()
  };
}

function severityOf(finding: Record<string, unknown>): keyof Omit<RiskSeverityCounts, 'total'> {
  const severity = String(finding.severity || 'info').toLowerCase();
  if (severity === 'critical' || severity === 'high' || severity === 'medium' || severity === 'low') return severity;
  return 'info';
}

function coverageFor(status: string): RiskTrendPoint['coverage'] {
  const normalized = status.toUpperCase();
  if (normalized === 'COMPLETED') return 'FULL';
  if (normalized === 'FAILED') return 'NONE';
  return 'PARTIAL';
}

function dueSoon(dueDate: string | null, now: number): boolean {
  if (!dueDate) return false;
  const due = Date.parse(dueDate);
  if (!Number.isFinite(due)) return false;
  return due <= now + KEV_DUE_SOON_DAYS * 86_400_000;
}

interface ScanAnalysis {
  scan: RiskScanRecord;
  findings: Record<string, unknown>[];
  cvesByFinding: string[][];
  uniqueCves: string[];
}

function analyzeScan(scan: RiskScanRecord, findings: Record<string, unknown>[]): ScanAnalysis {
  const cvesByFinding = findings.map(extractCveIds);
  const uniqueCves = normalizeCveIds(cvesByFinding.flat());
  return { scan, findings, cvesByFinding, uniqueCves };
}

export class RiskTrendService {
  private readonly deps: RiskTrendDeps;

  constructor(deps: Partial<RiskTrendDeps> = {}) {
    this.deps = { ...defaultDeps(), ...deps };
  }

  listTargets(limit = 50): string[] {
    return this.deps.listTargets(Math.min(200, Math.max(1, limit)));
  }

  getTrend(options: RiskTrendOptions = {}): RiskTrendResult {
    const requestedLimit = Number.isFinite(options.limit) ? Math.floor(options.limit as number) : DEFAULT_TREND_LIMIT;
    const limit = Math.min(MAX_TREND_LIMIT, Math.max(3, requestedLimit));
    const targets = this.listTargets(50);
    const rawTarget = typeof options.target === 'string' ? options.target.trim() : '';
    const target = rawTarget || targets[0] || null;
    const enrichmentStatus = this.deps.enrichmentStatus();
    const now = this.deps.now();
    const generatedAt = new Date(now).toISOString();

    if (!target) {
      return {
        target: null,
        targets,
        points: [],
        latestCves: [],
        enrichment: {
          status: enrichmentStatus,
          requestedCves: 0,
          missingCves: 0,
          highEpssThreshold: HIGH_EPSS_THRESHOLD
        },
        generatedAt
      };
    }

    const scans = this.deps.listScans(target, limit).slice().reverse();
    const analyses = scans.map(scan => analyzeScan(scan, this.deps.getFindings(scan.scanId)));
    const allCves = normalizeCveIds(analyses.flatMap(analysis => analysis.uniqueCves));
    const enrichmentMap = new Map(
      this.deps.getEnrichments(allCves).map(entry => [entry.cveId, entry])
    );

    const points: RiskTrendPoint[] = analyses.map(analysis => {
      const counts: RiskSeverityCounts = { critical: 0, high: 0, medium: 0, low: 0, info: 0, total: 0 };
      const cveSet = new Set<string>();
      const kevCveSet = new Set<string>();
      const epssScores: number[] = [];
      let kevFindings = 0;
      let highEpssFindings = 0;
      let kevDueSoonFindings = 0;

      for (let index = 0; index < analysis.findings.length; index += 1) {
        const finding = analysis.findings[index];
        counts[severityOf(finding)] += 1;
        counts.total += 1;
        const cves = analysis.cvesByFinding[index];
        if (cves.length === 0) continue;
        cves.forEach(cve => cveSet.add(cve));

        let findingKev = false;
        let findingDueSoon = false;
        let findingMaxEpss: number | null = null;
        for (const cve of cves) {
          const enrichment = enrichmentMap.get(cve);
          if (!enrichment) continue;
          if (enrichment.kev) {
            findingKev = true;
            kevCveSet.add(cve);
            if (dueSoon(enrichment.kevDueDate, now)) findingDueSoon = true;
          }
          if (enrichment.epssScore !== null) {
            if (findingMaxEpss === null || enrichment.epssScore > findingMaxEpss) findingMaxEpss = enrichment.epssScore;
          }
        }
        if (findingKev) kevFindings += 1;
        if (findingDueSoon) kevDueSoonFindings += 1;
        if (findingMaxEpss !== null) {
          epssScores.push(findingMaxEpss);
          if (findingMaxEpss >= HIGH_EPSS_THRESHOLD) highEpssFindings += 1;
        }
      }

      const rawScore = counts.critical * 10 + counts.high * 6 + counts.medium * 3 + counts.low;
      const riskScore = Math.min(100, rawScore);
      return {
        scanId: analysis.scan.scanId,
        target: analysis.scan.target,
        status: analysis.scan.status,
        startTime: analysis.scan.startTime,
        endTime: analysis.scan.endTime ?? null,
        coverage: coverageFor(analysis.scan.status),
        counts,
        riskScore,
        exploit: {
          uniqueCves: analysis.uniqueCves.length,
          enrichedCves: analysis.uniqueCves.filter(cve => enrichmentMap.has(cve)).length,
          scoredCves: analysis.uniqueCves.filter(cve => enrichmentMap.get(cve)?.epssScore !== null && enrichmentMap.get(cve)?.epssScore !== undefined).length,
          kevCves: kevCveSet.size,
          kevFindings,
          highEpssFindings,
          kevDueSoonFindings,
          maxEpss: epssScores.length > 0 ? Math.max(...epssScores) : null,
          avgEpss: epssScores.length > 0 ? epssScores.reduce((sum, value) => sum + value, 0) / epssScores.length : null
        }
      };
    });

    const latest = analyses[analyses.length - 1];
    const latestCves = latest
      ? this.buildLatestCves(latest, enrichmentMap)
      : [];

    return {
      target,
      targets,
      points,
      latestCves,
      enrichment: {
        status: enrichmentStatus,
        requestedCves: allCves.length,
        missingCves: allCves.filter(cve => !enrichmentMap.has(cve)).length,
        highEpssThreshold: HIGH_EPSS_THRESHOLD
      },
      generatedAt
    };
  }

  collectCves(target?: string, limit = 20): string[] {
    const scans = target
      ? this.deps.listScans(target, Math.min(30, Math.max(1, limit)))
      : this.deps.listRecentScans(Math.min(30, Math.max(1, limit)));
    const cves = normalizeCveIds(scans.flatMap(scan =>
      this.deps.getFindings(scan.scanId).flatMap(extractCveIds)
    ));
    return cves;
  }

  private buildLatestCves(analysis: ScanAnalysis, enrichmentMap: Map<string, CveEnrichment>): RiskCveRow[] {
    const rows = new Map<string, RiskCveRow>();
    for (let index = 0; index < analysis.findings.length; index += 1) {
      const finding = analysis.findings[index];
      const severity = severityOf(finding);
      for (const cve of analysis.cvesByFinding[index]) {
        const enrichment = enrichmentMap.get(cve);
        const existing = rows.get(cve);
        if (existing) {
          existing.count += 1;
          continue;
        }
        rows.set(cve, {
          cveId: cve,
          count: 1,
          severity,
          sampleFinding: String(finding.name || 'Unnamed finding'),
          scanner: String(finding.scanner || 'scanner'),
          epssScore: enrichment?.epssScore ?? null,
          epssPercentile: enrichment?.epssPercentile ?? null,
          kev: enrichment?.kev ?? false,
          kevDueDate: enrichment?.kevDueDate ?? null,
          kevName: enrichment?.kevName ?? null,
          kevRansomware: enrichment?.kevRansomware ?? null
        });
      }
    }
    const severityRank: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
    return Array.from(rows.values())
      .sort((a, b) => {
        if (a.kev !== b.kev) return a.kev ? -1 : 1;
        const aEpss = a.epssScore ?? -1;
        const bEpss = b.epssScore ?? -1;
        if (aEpss !== bEpss) return bEpss - aEpss;
        const severityDelta = (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9);
        if (severityDelta !== 0) return severityDelta;
        return b.count - a.count;
      })
      .slice(0, 15);
  }
}

export const riskTrendService = new RiskTrendService();
