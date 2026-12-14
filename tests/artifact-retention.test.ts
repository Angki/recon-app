import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ArtifactRetentionService } from '../electron/services/artifactRetention';

interface ScanFixture {
  status?: string;
  startTime?: string;
  files?: Record<string, string>;
}

function makeScan(root: string, scanId: string, fixture: ScanFixture = {}) {
  const dir = path.join(root, scanId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'scan_metadata.json'),
    JSON.stringify({
      scanId,
      status: fixture.status || 'COMPLETED',
      startTime: fixture.startTime || new Date().toISOString()
    })
  );
  for (const [relative, contents] of Object.entries(fixture.files || {})) {
    const target = path.join(dir, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  }
  return dir;
}

function tempReportsDir(t: { after: (fn: () => void) => void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recon-retention-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('retention prunes stale raw artifacts but preserves reports and active scans', t => {
  const root = tempReportsDir(t);
  const oldDir = makeScan(root, 'old-scan', {
    startTime: '2024-01-01T00:00:00.000Z',
    files: {
      'zap_home_123/session.data': 'x'.repeat(128),
      'engine.log': 'y'.repeat(64),
      'findings_old-scan.json': '[]',
      'ai_analysis.txt': 'summary'
    }
  });
  const activeDir = makeScan(root, 'active-scan', {
    status: 'RUNNING',
    startTime: '2024-01-01T00:00:00.000Z',
    files: { 'zap_home_456/session.data': 'z'.repeat(128) }
  });
  const freshDir = makeScan(root, 'fresh-scan', {
    files: { 'tool-output.log': 'fresh' }
  });

  const service = new ArtifactRetentionService(root);
  const usage = service.getUsage();
  assert.equal(usage.scans.length, 3);
  assert.ok(usage.totalBytes > 0);

  const result = service.enforce({ days: 30, maxBytes: 0, now: Date.parse('2026-01-01T00:00:00.000Z') });

  assert.equal(result.scansScanned, 3);
  assert.equal(result.scansPruned, 1);
  assert.ok(result.freedBytes > 0);

  assert.equal(fs.existsSync(path.join(oldDir, 'zap_home_123')), false);
  assert.equal(fs.existsSync(path.join(oldDir, 'engine.log')), false);
  assert.equal(fs.existsSync(path.join(oldDir, 'findings_old-scan.json')), true);
  assert.equal(fs.existsSync(path.join(oldDir, 'ai_analysis.txt')), true);
  assert.equal(fs.existsSync(path.join(activeDir, 'zap_home_456', 'session.data')), true);
  assert.equal(fs.existsSync(path.join(freshDir, 'tool-output.log')), true);
});

test('retention enforces the storage budget oldest-first', t => {
  const root = tempReportsDir(t);
  const olderDir = makeScan(root, 'older-scan', {
    startTime: '2025-12-01T00:00:00.000Z',
    files: { 'raw.bin': 'a'.repeat(100) }
  });
  const newerDir = makeScan(root, 'newer-scan', {
    startTime: '2025-12-20T00:00:00.000Z',
    files: { 'raw.bin': 'b'.repeat(100) }
  });

  const service = new ArtifactRetentionService(root);
  const result = service.enforce({ days: 3650, maxBytes: 300, now: Date.parse('2026-01-01T00:00:00.000Z') });

  assert.equal(fs.existsSync(path.join(olderDir, 'raw.bin')), false);
  assert.equal(fs.existsSync(path.join(newerDir, 'raw.bin')), true);
  assert.equal(fs.existsSync(path.join(olderDir, 'scan_metadata.json')), true);
  assert.equal(result.overBudget, false);
  assert.ok(result.totalBytes <= 300);
});
