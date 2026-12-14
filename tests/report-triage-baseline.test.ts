import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dbService } from '../electron/services/database';
import { reportService } from '../electron/services/reportService';

const baselineFinding = {
  id: 'baseline-persistent-finding',
  name: 'Persistent SQL Injection',
  severity: 'high',
  url: 'https://reports.example.com/login',
  description: 'SQL injection in login parameter',
  param: 'user'
};

const newFinding = {
  id: 'current-new-finding',
  name: 'Reflected XSS',
  severity: 'medium',
  url: 'https://reports.example.com/search',
  description: 'Reflected cross-site scripting',
  param: 'q'
};

test('reports carry triage labels and a baseline differential', async (t) => {
  const baselineId = 'report-baseline-scan';
  const currentId = 'report-current-scan';

  dbService.insertScan(baselineId, 'https://reports.example.com', 'COMPLETED', '2026-01-01T00:00:00.000Z', { tools: ['nuclei'] });
  dbService.insertScan(currentId, 'https://reports.example.com', 'COMPLETED', '2026-02-01T00:00:00.000Z', { tools: ['nuclei'] });
  dbService.insertFinding(baselineId, 'nuclei', baselineFinding);
  dbService.insertFinding(currentId, 'nuclei', baselineFinding);
  dbService.insertFinding(currentId, 'nuclei', newFinding);

  const currentFindings = dbService.getFindings(currentId);
  const xss = currentFindings.find(finding => finding.name === 'Reflected XSS');
  assert.ok(xss?.fingerprint);
  dbService.setTriageDecision(String(xss.fingerprint), 'false_positive', 'Confirmed by manual review', 'tester');

  const data = await reportService.compileReportData(currentId);
  assert.ok(data.baseline);
  assert.equal(data.baseline?.scanId, baselineId);
  assert.equal(data.baseline?.summary.newCount, 1);
  assert.equal(data.baseline?.summary.persistentCount, 1);

  const xssReportFinding = data.findings.find(finding => finding.name === 'Reflected XSS');
  assert.equal(xssReportFinding?.triageStatus, 'false_positive');
  assert.equal(xssReportFinding?.triageReason, 'Confirmed by manual review');

  const scanDir = await reportService.generateMarkdownReport(currentId);
  t.after(() => fs.rmSync(scanDir, { force: true }));
  const markdown = fs.readFileSync(scanDir, 'utf8');
  assert.match(markdown, /## Triage Status/);
  assert.match(markdown, /False Positive/);
  assert.match(markdown, /## Baseline Differential/);
  assert.match(markdown, /New Findings \(1\)/);

  const htmlPath = await reportService.generateHtmlReport(currentId);
  t.after(() => fs.rmSync(htmlPath, { force: true }));
  const html = fs.readFileSync(htmlPath, 'utf8');
  assert.match(html, /data-filter-type="triage"/);
  assert.match(html, /data-triage="false_positive"/);
  assert.match(html, /Baseline Differential/);
  assert.match(html, /data-finding-card/);
});
