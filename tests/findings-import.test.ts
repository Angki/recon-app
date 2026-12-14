import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FindingsImportService,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_FINDINGS,
  parseCsvRows,
  parseExternalFindings
} from '../electron/services/findingsImport';

const TARGET = 'https://target.example/';
const IMPORTED_AT = '2026-10-24T08:00:00.000Z';

function parse(content: string, format: 'json' | 'csv', sourceName = 'external') {
  return parseExternalFindings({ content, format, targetUrl: TARGET, sourceName, importedAt: IMPORTED_AT });
}

function harness(scan: { target: string } | null = { target: TARGET }) {
  const calls: Array<{ scanId: string; scanner: string; findings: Record<string, unknown>[] }> = [];
  const service = new FindingsImportService({
    getScan: () => scan,
    insertFindings: (scanId, scanner, findings) => {
      calls.push({ scanId, scanner, findings });
      return {
        insertedFindings: findings.slice(0, Math.max(0, findings.length - 1)),
        observationCount: 3,
        duplicateCount: findings.length > 0 ? 1 : 0
      };
    },
    now: () => Date.parse(IMPORTED_AT)
  });
  return { service, calls };
}

test('external findings import', async t => {
  await t.test('normalizes JSON aliases, severities, relative URLs, and provenance', () => {
    const content = JSON.stringify([
      {
        title: 'SQL Injection',
        risk: 'CRITICAL',
        endpoint: '/login',
        details: 'User input concatenated into SQL',
        category: 'injection',
        parameter: 'user',
        cwe: 'CWE-89',
        cve: 'CVE-2024-1000',
        proof: 'payload evidence',
        remediation: 'Use parameterized queries'
      },
      { finding: 'Reflected XSS', severity: 'Moderate', url: 'https://target.example/search?q=1', message: 'script reflected' },
      { name: 'Directory listing', severity: 'minor', location: '/uploads/' },
      { name: 'Unknown rating', severity: 'gibberish' },
      { title: 'No severity supplied' }
    ]);

    const parsed = parse(content, 'json', 'acunetix-export');
    assert.equal(parsed.total, 5);
    assert.equal(parsed.skipped, 0);
    assert.equal(parsed.findings.length, 5);

    const [sqlInjection, xss, listing, unknownSeverity, missing] = parsed.findings;
    assert.equal(sqlInjection.name, 'SQL Injection');
    assert.equal(sqlInjection.severity, 'critical');
    assert.equal(sqlInjection.url, 'https://target.example/login');
    assert.equal(sqlInjection.type, 'injection');
    assert.equal(sqlInjection.param, 'user');
    assert.equal(sqlInjection.cweId, 'CWE-89');
    assert.equal(sqlInjection.cveId, 'CVE-2024-1000');
    assert.equal(sqlInjection.evidence, 'payload evidence');
    assert.equal(sqlInjection.recommendation, 'Use parameterized queries');
    assert.deepEqual(sqlInjection.importedFrom, {
      source: 'acunetix-export',
      format: 'json',
      index: 0,
      importedAt: IMPORTED_AT
    });

    assert.equal(xss.severity, 'medium');
    assert.equal(xss.url, 'https://target.example/search?q=1');
    assert.equal(xss.description, 'script reflected');
    assert.equal(listing.severity, 'low');
    assert.equal(listing.url, 'https://target.example/uploads/');
    assert.equal(unknownSeverity.severity, 'info');
    assert.equal(missing.severity, 'info');
    assert.ok(parsed.warnings.some(warning => warning.includes("unknown severity 'gibberish'")));
  });

  await t.test('accepts JSON containers as well as bare arrays', () => {
    for (const key of ['findings', 'results', 'issues', 'vulnerabilities']) {
      const parsed = parse(JSON.stringify({ [key]: [{ name: 'Test', severity: 'high' }] }), 'json');
      assert.equal(parsed.findings.length, 1, `${key} container is supported`);
      assert.equal(parsed.findings[0].name, 'Test');
    }
    assert.throws(() => parse('{"other": []}', 'json'), /array of findings or an object with a findings\/results array/);
    assert.throws(() => parse('{not json', 'json'));
  });

  await t.test('skips malformed JSON entries and reports them', () => {
    const parsed = parse(JSON.stringify([{}, 'not-an-object', null, { name: 'Valid' }]), 'json');
    assert.equal(parsed.total, 4);
    assert.equal(parsed.findings.length, 1);
    assert.equal(parsed.skipped, 3);
    assert.ok(parsed.warnings.some(warning => warning.includes('non-object') || warning.includes('not an object')));
  });

  await t.test('parses quoted CSV fields, aliases, BOM, and CRLF', () => {
    const content = '\uFEFFTitle,Risk,Location,Details\r\n"SQL, Injection",High,/login,"Line one\nLine two"\r\n"Quote ""test""",Low,/q,';
    const parsed = parse(content, 'csv', 'burp.csv');

    assert.equal(parsed.total, 2);
    assert.equal(parsed.findings.length, 2);
    assert.equal(parsed.findings[0].name, 'SQL, Injection');
    assert.equal(parsed.findings[0].severity, 'high');
    assert.equal(parsed.findings[0].url, 'https://target.example/login');
    assert.equal(parsed.findings[0].description, 'Line one\nLine two');
    assert.deepEqual(parsed.findings[0].importedFrom, {
      source: 'burp.csv',
      format: 'csv',
      index: 1,
      importedAt: IMPORTED_AT
    });
    assert.equal(parsed.findings[1].name, 'Quote "test"');
    assert.equal(parsed.findings[1].severity, 'low');
  });

  await t.test('requires a name column and skips rows without a name', () => {
    assert.throws(() => parse('severity,url\nhigh,/login', 'csv'), /must include a name\/title\/finding column/);

    const parsed = parse('name,severity,url\n,high,/empty\nReal finding,medium,/ok\n', 'csv');
    assert.equal(parsed.total, 2);
    assert.equal(parsed.findings.length, 1);
    assert.equal(parsed.skipped, 1);
    assert.ok(parsed.warnings.some(warning => warning.startsWith('Row 2:')));
  });

  await t.test('treats blank CSV lines as non-rows', () => {
    const rows = parseCsvRows('a,b\n\n1,2\n');
    assert.deepEqual(rows, [['a', 'b'], [''], ['1', '2']]);
    const parsed = parse('name\n\nFirst\nSecond\n', 'csv');
    assert.equal(parsed.total, 2);
    assert.equal(parsed.findings.length, 2);
  });

  await t.test('truncates oversized fields and drops oversized URLs with warnings', () => {
    const parsed = parse(JSON.stringify([{
      name: 'N'.repeat(600),
      url: `https://target.example/${'p'.repeat(2_100)}`
    }]), 'json');
    assert.equal(parsed.findings[0].name.length, 500);
    assert.equal(parsed.findings[0].url, '');
    assert.ok(parsed.warnings.some(warning => warning.includes('name exceeded 500')));
    assert.ok(parsed.warnings.some(warning => warning.includes('URL exceeded')));
  });

  await t.test('caps imports at 5,000 findings', () => {
    const entries = Array.from({ length: MAX_IMPORT_FINDINGS + 1 }, (_, index) => ({ name: `finding-${index}` }));
    const parsed = parse(JSON.stringify(entries), 'json');
    assert.equal(parsed.findings.length, MAX_IMPORT_FINDINGS);
    assert.equal(parsed.total, MAX_IMPORT_FINDINGS + 1);
    assert.equal(parsed.skipped, 1);
    assert.ok(parsed.warnings.some(warning => warning.includes(`Only the first ${MAX_IMPORT_FINDINGS}`)));
  });

  await t.test('rejects empty, oversized, and entirely invalid payloads', () => {
    assert.throws(() => parse('   ', 'json'), /Import content is empty/);
    assert.throws(() => parse('a'.repeat(MAX_IMPORT_BYTES + 1), 'json'), /exceeds the 5 MB limit/);
    assert.throws(() => parse('[{"severity":"high"}]', 'json'), /No valid findings could be imported/);
    assert.throws(() => parse('name\n', 'csv'), /No valid findings could be imported/);
  });

  await t.test('imports through the service with the import scanner and provenance', () => {
    const { service, calls } = harness();
    const result = service.import({
      scanId: 'scan-1',
      format: 'json',
      content: JSON.stringify([{ name: 'A', severity: 'high' }, { name: 'B', severity: 'low' }]),
      sourceName: 'external-scanner'
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0].scanId, 'scan-1');
    assert.equal(calls[0].scanner, 'import');
    assert.equal(calls[0].findings.length, 2);
    assert.equal(calls[0].findings[1].importedFrom?.format, 'json');

    assert.deepEqual(result, {
      total: 2,
      inserted: 1,
      duplicates: 1,
      observations: 3,
      skipped: 0,
      warnings: []
    });
  });

  await t.test('defaults and truncates the source label', () => {
    const defaults = harness();
    defaults.service.import({
      scanId: 'scan-1',
      format: 'json',
      content: JSON.stringify([{ name: 'A' }])
    });
    assert.equal(defaults.calls[0].findings[0].importedFrom?.source, 'external');

    const longName = harness();
    longName.service.import({
      scanId: 'scan-1',
      format: 'json',
      content: JSON.stringify([{ name: 'A' }]),
      sourceName: 's'.repeat(200)
    });
    assert.equal((longName.calls[0].findings[0].importedFrom?.source as string).length, 120);
  });

  await t.test('refuses unknown scans and invalid formats', () => {
    const { service } = harness(null);
    assert.throws(
      () => service.import({ scanId: 'missing', format: 'json', content: '[]' }),
      /Scan not found/
    );
    assert.throws(
      () => service.import({ scanId: 'scan-1', format: 'xml' as 'json', content: '[]' }),
      /Import format must be 'json' or 'csv'/
    );
  });
});
