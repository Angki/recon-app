import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditService } from '../electron/services/audit';
import { dbService } from '../electron/services/database';

test('audit trail records redacted, queryable events', () => {
  auditService.record({
    category: 'scan',
    action: 'scan.start',
    target: 'https://example.com',
    details: {
      scanId: 'audit-scan-1',
      tools: 4,
      authorization: 'Bearer top-secret',
      nested: { password: 'hunter2', note: 'visible' }
    }
  });
  auditService.record({
    category: 'auth',
    action: 'profile.create',
    outcome: 'FAILURE',
    target: 'staging token',
    details: { type: 'bearer' }
  });

  const scanEvents = auditService.list({ category: 'scan' });
  const event = scanEvents.events.find(entry => entry.action === 'scan.start');
  assert.ok(event);
  assert.equal(event.outcome, 'SUCCESS');
  assert.equal(event.target, 'https://example.com');
  assert.equal(event.details?.scanId, 'audit-scan-1');
  assert.equal(event.details?.tools, 4);
  assert.equal(event.details?.authorization, '[REDACTED]');
  assert.deepEqual(event.details?.nested, { password: '[REDACTED]', note: 'visible' });

  const failure = auditService.list({ category: 'auth' }).events.find(entry => entry.action === 'profile.create');
  assert.equal(failure?.outcome, 'FAILURE');

  assert.ok(auditService.distinctCategories().includes('scan'));
  assert.ok(auditService.distinctCategories().includes('auth'));
});

test('audit trail paginates newest first', () => {
  for (let index = 0; index < 30; index += 1) {
    auditService.record({
      category: 'pagination-test',
      action: 'test.event',
      target: `target-${index}`,
      details: { index }
    });
  }

  const firstPage = auditService.list({ category: 'pagination-test', page: 1, limit: 10 });
  assert.equal(firstPage.total, 30);
  assert.equal(firstPage.events.length, 10);
  assert.equal(firstPage.totalPages, 3);
  assert.equal(firstPage.events[0].target, 'target-29');

  const lastPage = auditService.list({ category: 'pagination-test', page: 3, limit: 10 });
  assert.equal(lastPage.events.length, 10);
  assert.equal(lastPage.events[9].target, 'target-0');
});

test('audit schema is migrated and caps oversized list requests', () => {
  const version = dbService.getRawDatabase().prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number };
  assert.ok(version.version >= 8);
  const table = dbService.getRawDatabase().prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='audit_events'").get();
  assert.ok(table);

  const capped = auditService.list({ category: 'pagination-test', page: 1, limit: 100_000 });
  assert.equal(capped.limit, 200);
});
