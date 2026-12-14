import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ReportService } from '../electron/services/reportService';
import { dbService } from '../electron/services/database';
import { settingsStore } from '../electron/services/settings';

function seedScan(scanId: string) {
  dbService.insertScan(scanId, 'https://reports.example.test', 'COMPLETED', new Date(Date.now() - 60_000).toISOString(), {
    tools: ['nuclei']
  });
  dbService.updateScannerStatus(scanId, 'nuclei', 'COMPLETED', { resultCount: 2 });
  dbService.insertFinding(scanId, 'nuclei', {
    id: 'formula-injection',
    name: '=HYPERLINK("http://attacker.test","click me")',
    severity: 'high',
    scanner: 'nuclei',
    url: 'https://reports.example.test/search?q=1',
    description: 'Contains, commas and "double quotes" safely',
    httpRequest: 'GET /search HTTP/1.1\r\nHost: reports.example.test\r\nAuthorization: Bearer SECRET123\r\nCookie: session=abc',
    evidence: { password: 'supersecret', detail: 'error-based' }
  });
  dbService.insertFinding(scanId, 'nuclei', {
    id: 'normal-finding',
    name: 'Missing Security Header',
    severity: 'low',
    scanner: 'nuclei',
    url: 'https://reports.example.test/',
    description: 'Content-Security-Policy header is absent.'
  });
}

test('CSV export and report branding', async t => {
  const original = settingsStore.get();
  t.after(() => {
    settingsStore.save({
      reportBrandName: original.reportBrandName,
      reportBrandClassification: original.reportBrandClassification
    });
  });

  const scanId = `report_brand_${Date.now()}`;
  seedScan(scanId);
  const reports = new ReportService();

  await t.test('exports RFC 4180 CSV with redaction and formula neutralization', async () => {
    const csvPath = await reports.exportCsvReport(scanId);
    assert.equal(fs.existsSync(csvPath), true);
    const csv = fs.readFileSync(csvPath, 'utf8').replace(/^\uFEFF/, '');

    const header = csv.split('\r\n')[0];
    assert.equal(header, 'scan_id,target,finding_id,name,severity,scanner,url,triage_status,triage_actor,fingerprint,cve,cvss,description,evidence,http_request,http_response');
    assert.match(csv, /reports\.example\.test/);
    assert.match(csv, /Missing Security Header/);
    assert.match(csv, /untriaged/);

    assert.ok(csv.includes(`"'=HYPERLINK(""http://attacker.test"",""click me"")"`), 'formula must be prefixed and quoted');
    assert.equal(csv.includes(',=HYPERLINK'), false, 'no unquoted formula cell may remain');
    assert.ok(csv.includes('Contains, commas and ""double quotes"" safely'));

    assert.equal(csv.includes('SECRET123'), false, 'authorization bearer token must be redacted');
    assert.equal(csv.includes('supersecret'), false, 'evidence secrets must be redacted');
    assert.ok(csv.includes('Authorization: [REDACTED]'));
  });

  await t.test('renders escaped branding in HTML, Markdown, and JSON', async () => {
    settingsStore.save({
      reportBrandName: 'Acme Security <script>alert(1)</script>',
      reportBrandClassification: 'CLIENT CONFIDENTIAL'
    });

    const htmlPath = await reports.generateHtmlReport(scanId);
    const html = fs.readFileSync(htmlPath, 'utf8');
    assert.match(html, /Prepared by: <strong>Acme Security &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/strong>/);
    assert.match(html, /CLIENT CONFIDENTIAL/);
    assert.equal(html.includes('<script>alert(1)</script>'), false, 'branding must not inject executable HTML');

    const mdPath = await reports.generateMarkdownReport(scanId);
    const md = fs.readFileSync(mdPath, 'utf8');
    assert.match(md, /\*\*Prepared by:\*\* Acme Security <script>alert\(1\)<\/script>/);
    assert.match(md, /\*\*Classification:\*\* CLIENT CONFIDENTIAL/);

    const jsonPath = await reports.exportJsonReport(scanId);
    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    assert.deepEqual(parsed.branding, {
      name: 'Acme Security <script>alert(1)</script>',
      classification: 'CLIENT CONFIDENTIAL'
    });
  });

  await t.test('omits branding entirely when settings are empty', async () => {
    settingsStore.save({ reportBrandName: '', reportBrandClassification: '' });
    const jsonPath = await reports.exportJsonReport(scanId);
    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    assert.equal(parsed.branding, undefined);
    const htmlPath = await reports.generateHtmlReport(scanId);
    const html = fs.readFileSync(htmlPath, 'utf8');
    assert.equal(html.includes('Prepared by:'), false);
  });
});
