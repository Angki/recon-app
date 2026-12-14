import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RiskTrendService,
  type RiskScanRecord,
  type RiskTrendDeps
} from '../electron/services/risk/riskTrend';
import type { CveEnrichment, EnrichmentStatus } from '../electron/services/risk/riskEnrichment';

const TARGET = 'https://target.example/';
const NOW = Date.parse('2026-10-24T08:00:00.000Z');

const STATUS: EnrichmentStatus = {
  cachedCves: 2,
  kevCves: 1,
  epssFetchedAt: '2026-10-23T00:00:00.000Z',
  kevFetchedAt: '2026-10-23T00:00:00.000Z',
  kevCatalogVersion: '2026.10.23',
  lastAttemptAt: '2026-10-23T00:00:00.000Z',
  lastError: null,
  stale: false,
  staleAfterHours: 24
};

const SCANS: RiskScanRecord[] = [
  { scanId: 'scan-3', target: TARGET, status: 'COMPLETED', startTime: '2026-10-20T00:00:00.000Z', endTime: '2026-10-20T01:00:00.000Z' },
  { scanId: 'scan-2', target: TARGET, status: 'PARTIAL', startTime: '2026-10-10T00:00:00.000Z', endTime: '2026-10-10T01:00:00.000Z' },
  { scanId: 'scan-1', target: TARGET, status: 'COMPLETED', startTime: '2026-10-01T00:00:00.000Z', endTime: '2026-10-01T01:00:00.000Z' }
];

const FINDINGS: Record<string, Record<string, unknown>[]> = {
  'scan-1': [
    { name: 'SQL Injection', severity: 'high', scanner: 'nuclei', cveId: 'CVE-2021-44228' },
    { name: 'Missing headers', severity: 'low', scanner: 'posture' }
  ],
  'scan-2': [
    { name: 'Log4Shell RCE', severity: 'critical', scanner: 'nuclei', description: 'CVE-2021-44228' },
    { name: 'RCE variant', severity: 'critical', scanner: 'nuclei', cveId: 'CVE-2024-9999' },
    { name: 'XSS', severity: 'medium', scanner: 'nuclei' }
  ],
  'scan-3': [
    { name: 'Log4Shell exploit', severity: 'critical', scanner: 'nuclei', cveId: 'CVE-2021-44228' },
    { name: 'Same CVE observed again', severity: 'high', scanner: 'nuclei', description: 'CVE-2021-44228' },
    { name: 'Unenriched CVE', severity: 'medium', scanner: 'nuclei', cveId: 'CVE-2022-1111' }
  ]
};

const ENRICHMENTS: CveEnrichment[] = [
  {
    cveId: 'CVE-2021-44228',
    epssScore: 0.94,
    epssPercentile: 0.99,
    epssUpdatedAt: '2026-10-23',
    kev: true,
    kevDueDate: '2026-10-30',
    kevVendor: 'Apache',
    kevProduct: 'Log4j',
    kevName: 'Log4Shell',
    kevRansomware: true,
    kevCatalogVersion: '2026.10.23',
    fetchedAt: '2026-10-23T00:00:00.000Z'
  },
  {
    cveId: 'CVE-2024-9999',
    epssScore: 0.05,
    epssPercentile: 0.3,
    epssUpdatedAt: '2026-10-23',
    kev: false,
    kevDueDate: null,
    kevVendor: null,
    kevProduct: null,
    kevName: null,
    kevRansomware: null,
    kevCatalogVersion: '2026.10.23',
    fetchedAt: '2026-10-23T00:00:00.000Z'
  }
];

function deps(overrides: Partial<RiskTrendDeps> = {}): RiskTrendDeps {
  return {
    listTargets: () => [TARGET],
    listScans: (target, limit) => SCANS.filter(scan => scan.target === target).slice(0, limit),
    listRecentScans: limit => SCANS.slice(0, limit),
    getFindings: scanId => FINDINGS[scanId] || [],
    getEnrichments: ids => ENRICHMENTS.filter(entry => ids.includes(entry.cveId)),
    enrichmentStatus: () => STATUS,
    now: () => NOW,
    ...overrides
  };
}

test('risk trend aggregation', async t => {
  await t.test('builds chronological points with severity, KEV, and EPSS metrics', () => {
    const service = new RiskTrendService(deps());
    const trend = service.getTrend({ limit: 10 });

    assert.equal(trend.target, TARGET);
    assert.deepEqual(trend.targets, [TARGET]);
    assert.deepEqual(trend.points.map(point => point.scanId), ['scan-1', 'scan-2', 'scan-3']);

    const [first, second, third] = trend.points;
    assert.deepEqual(first.counts, { critical: 0, high: 1, medium: 0, low: 1, info: 0, total: 2 });
    assert.equal(first.riskScore, 7);
    assert.equal(first.coverage, 'FULL');
    assert.deepEqual(first.exploit, {
      uniqueCves: 1,
      enrichedCves: 1,
      scoredCves: 1,
      kevCves: 1,
      kevFindings: 1,
      highEpssFindings: 1,
      kevDueSoonFindings: 1,
      maxEpss: 0.94,
      avgEpss: 0.94
    });

    assert.deepEqual(second.counts, { critical: 2, high: 0, medium: 1, low: 0, info: 0, total: 3 });
    assert.equal(second.riskScore, 23);
    assert.equal(second.coverage, 'PARTIAL');
    assert.equal(second.exploit.uniqueCves, 2);
    assert.equal(second.exploit.kevFindings, 1);
    assert.equal(second.exploit.highEpssFindings, 1);
    assert.equal(second.exploit.maxEpss, 0.94);
    assert.ok(Math.abs((second.exploit.avgEpss ?? 0) - 0.495) < 1e-9);

    assert.equal(third.counts.total, 3);
    assert.equal(third.riskScore, 19);
    assert.equal(third.exploit.uniqueCves, 2, 'duplicate CVE references collapse per scan');
    assert.equal(third.exploit.enrichedCves, 1);
    assert.equal(third.exploit.kevFindings, 2, 'each finding that references a KEV CVE is counted');
    assert.equal(third.exploit.kevDueSoonFindings, 2);
    assert.equal(third.exploit.highEpssFindings, 2);
    assert.equal(third.exploit.maxEpss, 0.94);

    assert.equal(trend.enrichment.requestedCves, 3);
    assert.equal(trend.enrichment.missingCves, 1);
    assert.equal(trend.enrichment.highEpssThreshold, 0.1);
  });

  await t.test('ranks latest CVE exposure with KEV first and reports missing enrichment', () => {
    const service = new RiskTrendService(deps());
    const trend = service.getTrend({ limit: 10 });

    assert.deepEqual(trend.latestCves.map(row => row.cveId), ['CVE-2021-44228', 'CVE-2022-1111']);
    const log4shell = trend.latestCves[0];
    assert.equal(log4shell.count, 2);
    assert.equal(log4shell.kev, true);
    assert.equal(log4shell.epssScore, 0.94);
    assert.equal(log4shell.kevDueDate, '2026-10-30');
    assert.equal(log4shell.sampleFinding, 'Log4Shell exploit');
    assert.equal(log4shell.severity, 'critical');

    const missing = trend.latestCves[1];
    assert.equal(missing.kev, false);
    assert.equal(missing.epssScore, null);
    assert.equal(missing.count, 1);
  });

  await t.test('returns an empty trend for unknown targets without fabricating data', () => {
    const service = new RiskTrendService(deps());
    const trend = service.getTrend({ target: 'https://unknown.example/' });
    assert.equal(trend.target, 'https://unknown.example/');
    assert.deepEqual(trend.points, []);
    assert.deepEqual(trend.latestCves, []);
    assert.equal(trend.enrichment.requestedCves, 0);
    assert.equal(trend.enrichment.missingCves, 0);
  });

  await t.test('returns no target when scan history is empty', () => {
    const service = new RiskTrendService(deps({ listTargets: () => [], listScans: () => [] }));
    const trend = service.getTrend();
    assert.equal(trend.target, null);
    assert.deepEqual(trend.points, []);
    assert.equal(trend.enrichment.status.cachedCves, 2);
  });

  await t.test('collects unique CVEs for the selected target and recent scans', () => {
    const service = new RiskTrendService(deps());
    assert.deepEqual(service.collectCves(TARGET, 20), [
      'CVE-2021-44228',
      'CVE-2022-1111',
      'CVE-2024-9999'
    ]);
    assert.deepEqual(service.collectCves(undefined, 20), [
      'CVE-2021-44228',
      'CVE-2022-1111',
      'CVE-2024-9999'
    ]);
  });

  await t.test('respects the requested trend window', () => {
    const service = new RiskTrendService(deps());
    const trend = service.getTrend({ limit: 3 });
    assert.equal(trend.points.length, 3);
    const limited = new RiskTrendService(deps({
      listScans: (target, limit) => SCANS.filter(scan => scan.target === target).slice(0, limit)
    }));
    assert.equal(limited.getTrend({ limit: 1 }).points.length, 3, 'limit is clamped to a minimum of 3');
    assert.equal(limited.getTrend({ limit: 500 }).points.length, 3, 'only available scans are returned');
  });
});
