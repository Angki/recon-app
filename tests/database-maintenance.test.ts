import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dbService } from '../electron/services/database';

test('database activates incremental auto_vacuum and reclaims space after delete', () => {
  const db = dbService.getRawDatabase();

  assert.equal(Number(db.pragma('auto_vacuum', { simple: true })), 2);
  assert.equal(String(db.pragma('journal_mode', { simple: true })).toLowerCase(), 'wal');

  const latestMigration = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number };
  assert.ok(latestMigration.version >= 7);

  dbService.insertScan('vacuum-scan', 'https://example.com', 'COMPLETED', new Date().toISOString(), {});
  for (let i = 0; i < 40; i += 1) {
    dbService.insertFinding('vacuum-scan', 'nuclei', {
      id: `finding-${i}`,
      name: `Finding ${i}`,
      severity: 'low',
      url: `https://example.com/${i}`,
      description: 'x'.repeat(2048)
    });
  }

  const before = Number(db.pragma('freelist_count', { simple: true }) || 0);
  dbService.deleteScan('vacuum-scan');
  const after = Number(db.pragma('freelist_count', { simple: true }) || 0);

  assert.equal(dbService.getScanById('vacuum-scan'), null);
  assert.ok(after <= before);
  assert.equal(String(db.pragma('integrity_check', { simple: true })), 'ok');
});
