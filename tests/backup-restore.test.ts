import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { dbService } from '../electron/services/database';
import { BackupManager } from '../electron/services/db/backup';

test('restores a verified backup and keeps a pre-restore safety copy', async () => {
  const manager = new BackupManager();

  dbService.insertScan('restore-anchor', 'https://restore.example.com', 'COMPLETED', new Date().toISOString(), { tools: ['nuclei'] });
  dbService.insertScan('post-backup', 'https://later.example.com', 'COMPLETED', new Date().toISOString(), { tools: ['nuclei'] });

  const backup = await manager.createBackup(dbService.getRawDatabase(), 'restore-fixture.sqlite');
  assert.equal(manager.validateBackupFile(backup.backupPath).valid, true);

  dbService.insertScan('after-backup', 'https://newer.example.com', 'COMPLETED', new Date().toISOString(), { tools: [] });

  const result = await dbService.restoreFromBackup(backup.backupPath);

  assert.ok(fs.existsSync(result.safetyBackupPath));
  assert.match(path.basename(result.safetyBackupPath), /^pre_restore_safety_.*\.sqlite$/);
  assert.equal(manager.validateBackupFile(result.safetyBackupPath).valid, true);

  assert.ok(dbService.getScanById('restore-anchor'));
  assert.ok(dbService.getScanById('post-backup'));
  assert.equal(dbService.getScanById('after-backup'), null);
  assert.ok(result.scanCount >= 2);
  assert.equal(typeof result.findingCount, 'number');

  dbService.insertScan('after-restore', 'https://usable.example.com', 'COMPLETED', new Date().toISOString(), { tools: [] });
  assert.ok(dbService.getScanById('after-restore'));
});

test('rejects invalid backup files before touching the live database', async () => {
  const manager = new BackupManager();
  const fakePath = path.join(manager.getBackupDir(), 'corrupt.sqlite');
  fs.writeFileSync(fakePath, 'not a sqlite database at all, just plain text padding to exceed the size check');

  await assert.rejects(
    () => dbService.restoreFromBackup(fakePath),
    /Backup validation failed/
  );
  assert.ok(dbService.getScanById('restore-anchor'));
});

test('refuses to restore while a scan is active', async () => {
  const manager = new BackupManager();
  const backups = manager.listBackups();
  const fixture = backups.find(entry => entry.filename === 'restore-fixture.sqlite');
  assert.ok(fixture);

  dbService.insertScan('active-restore-blocker', 'https://active.example.com', 'RUNNING', new Date().toISOString(), { tools: [] });
  await assert.rejects(
    () => dbService.restoreFromBackup(fixture.path),
    /active/
  );
  dbService.updateScanStatus('active-restore-blocker', 'STOPPED', new Date().toISOString());
});
