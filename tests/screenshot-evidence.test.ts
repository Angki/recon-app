import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dbService } from '../electron/services/database';
import { settingsStore } from '../electron/services/settings';
import {
  ScreenshotService,
  MAX_SCREENSHOT_BYTES,
  type CapturedImage,
  type ScreenshotBackend
} from '../electron/services/screenshotService';
import { ReportService } from '../electron/services/reportService';

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

class FakeBackend implements ScreenshotBackend {
  calls: string[] = [];
  failOn: (url: string) => string | null = () => null;

  async capture(url: string): Promise<CapturedImage> {
    this.calls.push(url);
    const failure = this.failOn(url);
    if (failure) throw new Error(failure);
    return { data: PNG_1PX, width: 1280, height: 800 };
  }
}

const scope = {
  id: 'scope-screenshot-test',
  name: 'Screenshot test scope',
  targetCanonical: 'https://example.test',
  allowlistDomains: ['example.test'],
  excludedPaths: ['/admin/danger'],
  excludedQueryParams: []
};

function seedScan(scanId: string, status = 'COMPLETED') {
  dbService.insertScan(scanId, 'https://example.test/', status, new Date().toISOString(), {
    tools: ['nuclei'],
    scope
  });
  const insert = dbService.getRawDatabase().prepare(
    'INSERT INTO endpoints(scanId, url, method, parameters, sources, inScope) VALUES(?,?,?,?,?,?)'
  );
  insert.run(scanId, 'https://example.test/products', 'GET', '[]', '[]', 1);
  insert.run(scanId, 'https://example.test/login', 'POST', '[]', '[]', 1);
  insert.run(scanId, 'https://evil.test/collect', 'GET', '[]', '[]', 1);
  insert.run(scanId, 'https://example.test/logout', 'GET', '[]', '[]', 1);
  insert.run(scanId, 'https://example.test/account', 'GET', '[]', '[]', 1);
  insert.run(scanId, 'https://example.test/admin/danger', 'GET', '[]', '[]', 1);
}

test('screenshot evidence', async t => {
  const original = settingsStore.get();
  t.after(() => {
    settingsStore.save({
      screenshotCapture: original.screenshotCapture,
      screenshotMaxCount: original.screenshotMaxCount,
      screenshotTimeoutMs: original.screenshotTimeoutMs
    });
  });

  const backend = new FakeBackend();
  const service = new ScreenshotService(backend);
  const scanId = `shot_scan_${Date.now()}`;
  seedScan(scanId);

  await t.test('only captures in-scope, non-destructive GET targets and records failures', async () => {
    settingsStore.save({ screenshotCapture: true, screenshotMaxCount: 3, screenshotTimeoutMs: 5000 });
    backend.failOn = url => (url.includes('/account') ? 'net::ERR_CONNECTION_REFUSED' : null);

    const summary = await service.captureForScan(scanId);

    assert.equal(summary.enabled, true);
    assert.equal(summary.eligible, 3, 'target + products + account are eligible');
    assert.equal(summary.selected, 3);
    assert.equal(summary.captured, 2);
    assert.equal(summary.failed, 1);
    assert.equal(summary.skipped, 0);

    assert.deepEqual(backend.calls, [
      'https://example.test/',
      'https://example.test/products',
      'https://example.test/account'
    ]);

    const records = service.list(scanId);
    assert.equal(records.length, 3);
    const failed = records.find(row => row.status === 'FAILED');
    assert.ok(failed);
    assert.match(failed.reason || '', /ERR_CONNECTION_REFUSED/);
    assert.equal(failed.exists, false);

    const captured = records.filter(row => row.status === 'CAPTURED');
    assert.equal(captured.length, 2);
    assert.ok(captured.every(row => row.exists));
    assert.ok(captured.every(row => row.bytes === PNG_1PX.length));
  });

  await t.test('reuses existing records unless force is requested', async () => {
    backend.calls = [];
    const summary = await service.captureForScan(scanId);
    assert.equal(summary.captured, 2);
    assert.equal(summary.failed, 1);
    assert.equal(summary.reason, 'Screenshots were already captured for this scan.');
    assert.equal(backend.calls.length, 0);
  });

  await t.test('reads captured images as bounded data URLs', async () => {
    const captured = service.list(scanId).find(row => row.status === 'CAPTURED');
    assert.ok(captured);
    const result = await service.readScreenshot(scanId, captured.id);
    assert.ok(result.dataUrl.startsWith('data:image/png;base64,'));
    assert.equal(result.record.exists, true);
    await assert.rejects(service.readScreenshot(scanId, 999999), /not found/i);
  });

  await t.test('rejects screenshot paths that escape the scan directory', async () => {
    const captured = service.list(scanId).find(row => row.status === 'CAPTURED');
    assert.ok(captured);
    const raw = dbService.getRawDatabase()
      .prepare('SELECT filePath FROM scan_screenshots WHERE id = ?')
      .get(captured.id) as { filePath: string };
    const update = dbService.getRawDatabase().prepare('UPDATE scan_screenshots SET filePath = ? WHERE id = ?');
    update.run('C:\\Windows\\win.ini', captured.id);
    await assert.rejects(service.readScreenshot(scanId, captured.id), /outside the scan capture directory/i);
    update.run(raw.filePath, captured.id);
  });

  await t.test('honors the configured capture bound', async () => {
    settingsStore.save({ screenshotMaxCount: 1 });
    backend.calls = [];
    backend.failOn = () => null;
    const boundedScanId = `shot_bound_${Date.now()}`;
    seedScan(boundedScanId);

    const summary = await service.captureForScan(boundedScanId, { force: true });
    assert.equal(summary.eligible, 3);
    assert.equal(summary.selected, 1);
    assert.equal(summary.captured, 1);
    assert.equal(summary.skipped, 2);
    assert.deepEqual(backend.calls, ['https://example.test/']);
  });

  await t.test('refuses disabled capture and non-terminal scans', async () => {
    settingsStore.save({ screenshotCapture: false, screenshotMaxCount: 3 });
    const disabledScanId = `shot_disabled_${Date.now()}`;
    seedScan(disabledScanId);
    backend.calls = [];

    const disabled = await service.captureForScan(disabledScanId);
    assert.equal(disabled.enabled, false);
    assert.match(disabled.reason || '', /disabled/i);
    assert.equal(backend.calls.length, 0);

    const runningScanId = `shot_running_${Date.now()}`;
    seedScan(runningScanId, 'RUNNING');
    const running = await service.captureForScan(runningScanId, { force: true });
    assert.match(running.reason || '', /completed scan/i);
    assert.equal(backend.calls.length, 0);
  });

  await t.test('enforces the PNG size limit and reports oversize captures as failed', async () => {
    settingsStore.save({ screenshotCapture: true, screenshotMaxCount: 1 });
    const bigBackend: ScreenshotBackend = {
      async capture() {
        return { data: Buffer.alloc(MAX_SCREENSHOT_BYTES + 1), width: 1280, height: 800 };
      }
    };
    const bigService = new ScreenshotService(bigBackend);
    const oversizeScanId = `shot_oversize_${Date.now()}`;
    seedScan(oversizeScanId);

    const summary = await bigService.captureForScan(oversizeScanId, { force: true });
    assert.equal(summary.captured, 0);
    assert.equal(summary.failed, 1);
    assert.match(summary.records[0].reason || '', /5 MB limit/i);
  });

  await t.test('embeds screenshots in HTML, Markdown, and JSON reports', async () => {
    // The path containment test temporarily broke a record; force a clean capture set.
    settingsStore.save({ screenshotCapture: true, screenshotMaxCount: 3 });
    backend.failOn = () => null;
    await service.captureForScan(scanId, { force: true });

    const reports = new ReportService();
    const htmlPath = await reports.generateHtmlReport(scanId);
    const html = fs.readFileSync(htmlPath, 'utf8');
    assert.match(html, /Screenshot Evidence/);
    assert.match(html, /data:image\/png;base64,/);

    const mdPath = await reports.generateMarkdownReport(scanId);
    const md = fs.readFileSync(mdPath, 'utf8');
    assert.match(md, /## Screenshot Evidence/);
    assert.match(md, /!\[Screenshot of https:\/\/example\.test\/\]\(\.\/screenshots\/shot-1-[a-f0-9]+\.png\)/);

    const jsonPath = await reports.exportJsonReport(scanId);
    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    assert.ok(Array.isArray(parsed.screenshots));
    assert.equal(parsed.screenshots.length, 3);
    assert.ok(parsed.screenshots.every((shot: { relativePath: string }) => /^screenshots\/shot-\d+-[a-f0-9]+\.png$/.test(shot.relativePath)));
  });
});
