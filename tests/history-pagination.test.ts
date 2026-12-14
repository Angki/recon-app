import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dbService } from '../electron/services/database';

test('history pagination slices scans without loading every engine status', () => {
  dbService.clearAllScans();
  for (let i = 0; i < 30; i += 1) {
    const scanId = `page-scan-${String(i).padStart(2, '0')}`;
    const startTime = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
    dbService.insertScan(scanId, `https://page-${i}.example.com`, i % 2 === 0 ? 'COMPLETED' : 'FAILED', startTime, {});
    dbService.updateScannerStatus(scanId, 'nuclei', i % 2 === 0 ? 'COMPLETED' : 'FAILED', { resultCount: i });
  }

  const first = dbService.getHistoryPage({ page: 1, limit: 10 });
  assert.equal(first.total, 30);
  assert.equal(first.totalPages, 3);
  assert.equal(first.scans.length, 10);
  assert.equal(first.scans[0].scanId, 'page-scan-29');
  assert.equal((first.scans[0].engineStatuses as Record<string, { status: string }>).nuclei.status, 'FAILED');

  const last = dbService.getHistoryPage({ page: 3, limit: 10 });
  assert.equal(last.scans.length, 10);
  assert.equal(last.scans[9].scanId, 'page-scan-00');

  const completed = dbService.getHistoryPage({ page: 1, limit: 10, status: 'completed' });
  assert.equal(completed.total, 15);
  assert.ok(completed.scans.every(scan => scan.status === 'COMPLETED'));

  const searched = dbService.getHistoryPage({ page: 1, limit: 10, search: 'page-scan-07' });
  assert.equal(searched.total, 1);
  assert.equal(searched.scans[0].scanId, 'page-scan-07');
});

test('baseline candidates require the same normalized target and a completed status', () => {
  const completedAt = new Date().toISOString();
  dbService.insertScan('baseline-current', 'https://app.example.com/portal', 'COMPLETED', completedAt, {});
  dbService.insertScan('baseline-same-path', 'https://app.example.com/portal/', 'COMPLETED', completedAt, {});
  dbService.insertScan('baseline-other-path', 'https://app.example.com/admin', 'COMPLETED', completedAt, {});
  dbService.insertScan('baseline-other-host', 'https://api.example.com/portal', 'COMPLETED', completedAt, {});
  dbService.insertScan('baseline-failed', 'https://app.example.com/portal', 'FAILED', completedAt, {});

  const candidates = dbService.getBaselineCandidates('baseline-current');
  assert.deepEqual(candidates.map(scan => scan.scanId), ['baseline-same-path']);
});
