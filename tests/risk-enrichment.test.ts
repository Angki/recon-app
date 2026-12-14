import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ENRICHMENT_STALE_HOURS,
  MAX_REFRESH_CVES,
  extractCveIds,
  normalizeCveIds,
  parseEpssResponse,
  parseKevCatalog,
  RiskEnrichmentService,
  type CveEnrichment,
  type CveEnrichmentRepository,
  type EnrichmentStatus
} from '../electron/services/risk/riskEnrichment';

const NOW = Date.parse('2026-10-24T08:00:00.000Z');

class MemoryRepository implements CveEnrichmentRepository {
  rows = new Map<string, CveEnrichment>();
  meta = new Map<string, string | null>();

  getMeta(key: string): string | null {
    return this.meta.get(key) ?? null;
  }

  setMeta(key: string, value: string | null): void {
    this.meta.set(key, value);
  }

  getMany(cveIds: string[]): CveEnrichment[] {
    return cveIds.map(cveId => this.rows.get(cveId)).filter((row): row is CveEnrichment => Boolean(row));
  }

  upsertAll(rows: CveEnrichment[]): void {
    for (const row of rows) this.rows.set(row.cveId, { ...row });
  }

  stats(): { cachedCves: number; kevCves: number } {
    const all = Array.from(this.rows.values());
    return { cachedCves: all.length, kevCves: all.filter(row => row.kev).length };
  }
}

function enrichment(cveId: string, overrides: Partial<CveEnrichment> = {}): CveEnrichment {
  return {
    cveId,
    epssScore: 0.9,
    epssPercentile: 0.99,
    epssUpdatedAt: '2026-10-20',
    kev: true,
    kevDueDate: '2026-11-01',
    kevVendor: 'Apache',
    kevProduct: 'Log4j',
    kevName: 'Log4Shell',
    kevRansomware: false,
    kevCatalogVersion: '2026.10.20',
    fetchedAt: '2026-10-20T00:00:00.000Z',
    ...overrides
  };
}

function epssResponse(entries: Array<{ cve: string; epss: number; percentile: number }>) {
  return {
    status: 'OK',
    data: entries.map(entry => ({ ...entry, date: '2026-10-23' }))
  };
}

const KEV_RESPONSE = {
  catalogVersion: '2026.10.23',
  dateReleased: '2026-10-23T00:00:00.000Z',
  vulnerabilities: [
    {
      cveID: 'CVE-2021-44228',
      vendorProject: 'Apache',
      product: 'Log4j',
      vulnerabilityName: 'Log4Shell',
      dueDate: '2021-12-24',
      knownRansomwareCampaignUse: 'Known'
    },
    {
      cveID: 'not-a-cve',
      vendorProject: 'Invalid'
    }
  ]
};

type FetchCall = { url: string; init?: { signal?: AbortSignal } };

function fakeFetch(handler: (url: string) => unknown) {
  const calls: FetchCall[] = [];
  const fetchImpl = async (url: string, init?: { signal?: AbortSignal }) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => handler(url)
    };
  };
  return { fetchImpl, calls };
}

function statusOf(repo: MemoryRepository): EnrichmentStatus {
  const service = new RiskEnrichmentService({ repository: repo, now: () => NOW, fetch: async () => { throw new Error('unused'); } });
  return service.status();
}

test('risk enrichment parsing', async t => {
  await t.test('normalizes and deduplicates CVE identifiers', () => {
    assert.deepEqual(
      normalizeCveIds(['cve-2021-44228', 'CVE-2021-44228', 'not-a-cve', ' CVE-2024-6387 ', '', undefined, null]),
      ['CVE-2021-44228', 'CVE-2024-6387']
    );
  });

  await t.test('extracts explicit CVE fields and identifiers in finding text', () => {
    assert.deepEqual(
      extractCveIds({
        cveId: 'CVE-2021-44228',
        name: 'Log4Shell (CVE-2021-44228)',
        description: 'also see cve-2024-6387 and CVE-2021-44228',
        id: 'finding-1'
      }),
      ['CVE-2021-44228', 'CVE-2024-6387']
    );
    assert.deepEqual(extractCveIds({ name: 'No vulnerability identifier' }), []);
  });

  await t.test('validates EPSS scores and percentiles', () => {
    const entries = parseEpssResponse(epssResponse([
      { cve: 'CVE-2021-44228', epss: 0.944, percentile: 0.999 },
      { cve: 'invalid', epss: 0.5, percentile: 0.5 },
      { cve: 'CVE-2024-0001', epss: 1.5, percentile: 0.5 },
      { cve: 'CVE-2024-0002', epss: 0.5, percentile: -0.1 }
    ]));
    assert.equal(entries.length, 1);
    assert.deepEqual(entries[0], {
      cveId: 'CVE-2021-44228',
      score: 0.944,
      percentile: 0.999,
      updatedAt: '2026-10-23'
    });
    assert.throws(() => parseEpssResponse({}), /data array/);
  });

  await t.test('validates the KEV catalog and ignores malformed entries', () => {
    const catalog = parseKevCatalog(KEV_RESPONSE);
    assert.equal(catalog.version, '2026.10.23');
    assert.equal(catalog.entries.size, 1);
    const entry = catalog.entries.get('CVE-2021-44228');
    assert.equal(entry?.name, 'Log4Shell');
    assert.equal(entry?.product, 'Log4j');
    assert.equal(entry?.ransomware, true);
    assert.equal(entry?.dueDate, '2021-12-24');
    assert.throws(() => parseKevCatalog({ vulnerabilities: 'nope' }), /vulnerabilities array/);
  });
});

test('risk enrichment refresh', async t => {
  await t.test('refreshes EPSS and KEV into the cache', async () => {
    const repo = new MemoryRepository();
    const { fetchImpl, calls } = fakeFetch(url => (
      url.includes('api.first.org') ? epssResponse([
        { cve: 'CVE-2021-44228', epss: 0.944, percentile: 0.999 },
        { cve: 'CVE-2023-0001', epss: 0.02, percentile: 0.4 }
      ]) : KEV_RESPONSE
    ));
    const service = new RiskEnrichmentService({
      repository: repo,
      fetch: fetchImpl,
      now: () => NOW,
      logWarn: () => undefined
    });

    const result = await service.refresh(['cve-2021-44228', 'CVE-2023-0001', 'bad']);
    assert.equal(result.success, true);
    assert.equal(result.requested, 2);
    assert.equal(result.updated, 2);
    assert.equal(result.epssCount, 2);
    assert.equal(result.kevCount, 1);
    assert.equal(calls.length, 2);

    const log4shell = repo.rows.get('CVE-2021-44228');
    assert.equal(log4shell?.epssScore, 0.944);
    assert.equal(log4shell?.kev, true);
    assert.equal(log4shell?.kevCatalogVersion, '2026.10.23');
    assert.equal(log4shell?.kevRansomware, true);
    assert.equal(log4shell?.fetchedAt, new Date(NOW).toISOString());

    const second = repo.rows.get('CVE-2023-0001');
    assert.equal(second?.kev, false, 'successful KEV lookups clear stale KEV flags');
    assert.equal(second?.epssScore, 0.02);
    assert.equal(second?.kevName, null);

    const status = service.status();
    assert.equal(status.cachedCves, 2);
    assert.equal(status.kevCves, 1);
    assert.equal(status.stale, false);
    assert.equal(status.lastError, null);
    assert.equal(status.kevCatalogVersion, '2026.10.23');
  });

  await t.test('keeps serving cached values when the network is offline', async () => {
    const repo = new MemoryRepository();
    repo.upsertAll([enrichment('CVE-2021-44228')]);
    const service = new RiskEnrichmentService({
      repository: repo,
      fetch: async () => { throw new Error('offline'); },
      now: () => NOW,
      logWarn: () => undefined
    });

    const result = await service.refresh(['CVE-2021-44228']);
    assert.equal(result.success, false);
    assert.match(result.error || '', /EPSS fetch failed: offline/);
    assert.match(result.error || '', /KEV fetch failed: offline/);
    assert.equal(result.updated, 1);

    const cached = repo.rows.get('CVE-2021-44228');
    assert.equal(cached?.epssScore, 0.9, 'cached EPSS survives a failed refresh');
    assert.equal(cached?.kev, true, 'cached KEV survives a failed refresh');
    assert.equal(cached?.kevName, 'Log4Shell');

    const status = statusOf(repo);
    assert.equal(status.stale, true);
    assert.match(status.lastError || '', /offline/);
  });

  await t.test('preserves prior EPSS when only the KEV catalog is reachable', async () => {
    const repo = new MemoryRepository();
    repo.upsertAll([enrichment('CVE-2021-44228')]);
    const { fetchImpl } = fakeFetch(url => {
      if (url.includes('api.first.org')) throw new Error('EPSS unavailable');
      return KEV_RESPONSE;
    });
    const service = new RiskEnrichmentService({
      repository: repo,
      fetch: fetchImpl,
      now: () => NOW,
      logWarn: () => undefined
    });

    const result = await service.refresh(['CVE-2021-44228']);
    assert.equal(result.success, false);
    const cached = repo.rows.get('CVE-2021-44228');
    assert.equal(cached?.epssScore, 0.9);
    assert.equal(cached?.kev, true);
    assert.equal(repo.getMeta('epss.fetchedAt'), null);
    assert.equal(repo.getMeta('kev.fetchedAt'), new Date(NOW).toISOString());
  });

  await t.test('clears stale scores when a successful EPSS response omits a CVE', async () => {
    const repo = new MemoryRepository();
    repo.upsertAll([enrichment('CVE-2024-1111', { kev: false })]);
    const { fetchImpl } = fakeFetch(url => (
      url.includes('api.first.org') ? epssResponse([]) : { vulnerabilities: [] }
    ));
    const service = new RiskEnrichmentService({
      repository: repo,
      fetch: fetchImpl,
      now: () => NOW,
      logWarn: () => undefined
    });

    const result = await service.refresh(['CVE-2024-1111']);
    assert.equal(result.success, true);
    const cached = repo.rows.get('CVE-2024-1111');
    assert.equal(cached?.epssScore, null);
    assert.equal(cached?.epssPercentile, null);
    assert.equal(cached?.kev, false);
    assert.equal(result.epssCount, 0);
  });

  await t.test('batches EPSS requests and caps the CVE count', async () => {
    const repo = new MemoryRepository();
    const { fetchImpl, calls } = fakeFetch(url => (
      url.includes('api.first.org') ? epssResponse([]) : { vulnerabilities: [] }
    ));
    const service = new RiskEnrichmentService({
      repository: repo,
      fetch: fetchImpl,
      now: () => NOW,
      logWarn: () => undefined
    });

    const cves = Array.from({ length: 250 }, (_, index) => `CVE-2024-${String(index + 1).padStart(4, '0')}`);
    const result = await service.refresh(cves);
    assert.equal(result.requested, 250);
    assert.equal(calls.filter(call => call.url.includes('api.first.org')).length, 3);
    assert.equal(calls.filter(call => call.url.includes('cisa.gov')).length, 1);

    const oversized = Array.from({ length: MAX_REFRESH_CVES + 25 }, (_, index) => `CVE-2023-${String(index + 1).padStart(4, '0')}`);
    const capped = await service.refresh(oversized);
    assert.equal(capped.requested, MAX_REFRESH_CVES);
  });

  await t.test('does not hit the network when there are no CVEs', async () => {
    const repo = new MemoryRepository();
    const { fetchImpl, calls } = fakeFetch(() => epssResponse([]));
    const service = new RiskEnrichmentService({ repository: repo, fetch: fetchImpl, now: () => NOW, logWarn: () => undefined });
    const result = await service.refresh(['invalid', '']);
    assert.equal(result.success, true);
    assert.equal(result.requested, 0);
    assert.equal(calls.length, 0);
    assert.equal(service.status().cachedCves, 0);
  });

  await t.test('marks cache stale after the configured window', () => {
    const repo = new MemoryRepository();
    repo.setMeta('epss.fetchedAt', new Date(NOW - ENRICHMENT_STALE_HOURS * 3_600_000 - 1).toISOString());
    repo.setMeta('kev.fetchedAt', new Date(NOW - ENRICHMENT_STALE_HOURS * 3_600_000 - 1).toISOString());
    assert.equal(statusOf(repo).stale, true);

    repo.setMeta('epss.fetchedAt', new Date(NOW - 60_000).toISOString());
    assert.equal(statusOf(repo).stale, false);
  });
});
