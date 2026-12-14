import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dbService } from '../electron/services/database';
import { endpointInventory } from '../electron/services/endpointInventory';
import { normalizeInScopeHosts, discoveredHostsFile } from '../electron/services/hostInventory';
import type { ScannerContext } from '../electron/services/scanners/types';
import type { EngagementScope } from '../electron/services/workspace/scopeEnforcement';

const scope: EngagementScope = {
  id: 'scope-1',
  name: 'Example engagement',
  targetCanonical: 'https://example.com',
  allowlistDomains: ['example.com', '*.api.example.com'],
  excludedPaths: ['/admin'],
  excludedQueryParams: ['logout']
};

function context(dir: string): ScannerContext {
  return {
    scanId: 'scope-wiring-scan',
    targetUrl: 'https://example.com',
    domain: 'example.com',
    scannerName: 'katana',
    bin: 'fixture',
    outDir: dir,
    config: { scope },
    timestamp: '2026-01-01T00:00:00.000Z',
    outputFile: path.join(dir, 'engine.out'),
    jsonFile: path.join(dir, 'engine.json'),
    xmlFile: path.join(dir, 'engine.xml'),
    sender: {} as unknown as ScannerContext['sender'],
    settings: {}
  };
}

test('host inventory filters subdomains that are outside the engagement scope', () => {
  assert.deepEqual(
    normalizeInScopeHosts('https://example.com', [
      'example.com',
      'api.example.com',
      'v1.api.example.com',
      'evil.example.net'
    ], scope),
    ['api.example.com', 'example.com', 'v1.api.example.com']
  );

  assert.deepEqual(
    normalizeInScopeHosts('https://example.com', ['example.com', 'api.example.com'], {
      ...scope,
      allowlistDomains: ['example.com']
    }),
    ['example.com']
  );
});

test('discovered hosts file is rewritten so downstream engines never read out-of-scope hosts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-hosts-'));
  const ctx = context(dir);
  fs.writeFileSync(path.join(dir, 'discovered_hosts.txt'), 'example.com\napi.example.com\nevil.example.net\n');

  const file = discoveredHostsFile(ctx);
  assert.equal(file, path.join(dir, 'discovered_hosts.txt'));
  const persisted = fs.readFileSync(file!, 'utf8').split(/\r?\n/).filter(Boolean).sort();
  assert.deepEqual(persisted, ['api.example.com', 'example.com']);
});

test('endpoint inventory stores only in-scope endpoints and respects exclusions', () => {
  const scanId = 'scope-endpoint-scan';
  dbService.insertScan(scanId, 'https://example.com', 'COMPLETED', new Date().toISOString(), {});
  const scanDir = path.join(os.homedir(), 'Documents', 'SecOpsScans', 'reports', scanId);
  fs.mkdirSync(scanDir, { recursive: true });

  endpointInventory.insert(scanId, 'https://example.com', 'katana', [
    { url: 'https://example.com/portal', method: 'GET', parameters: [] },
    { url: 'https://api.example.com/v1/users?id=1', method: 'GET', parameters: [] },
    { url: 'https://evil.example.net/dump', method: 'GET', parameters: [] },
    { url: 'https://example.com/admin/users', method: 'GET', parameters: [] },
    { url: 'https://example.com/portal?logout=1', method: 'GET', parameters: [] }
  ], scope);

  const rows = dbService.getRawDatabase()
    .prepare('SELECT url, inScope FROM endpoints WHERE scanId = ? ORDER BY url')
    .all(scanId) as Array<{ url: string; inScope: number }>;

  assert.deepEqual(rows.map(row => row.url), [
    'https://api.example.com/v1/users?id=1',
    'https://example.com/portal'
  ]);
  assert.ok(rows.every(row => row.inScope === 1));

  const targets = fs.readFileSync(path.join(scanDir, 'discovered_endpoints.txt'), 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .sort();
  assert.deepEqual(targets, [
    'https://api.example.com/v1/users?id=1',
    'https://example.com/',
    'https://example.com/portal'
  ]);
});
