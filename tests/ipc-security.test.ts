import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSettingsPatch } from '../electron/services/settings';
import { isTrustedRendererUrl } from '../electron/services/platform/ipcSecurity';

test('settings patch schema validation', async (t) => {
  await t.test('accepts known keys with valid values', () => {
    const patch = validateSettingsPatch({
      nucleiPath: 'C:\\Tools\\nuclei.exe',
      sqlmapScriptPath: 'C:\\Tools\\sqlmap\\sqlmap.py',
      aiPolicy: 'hybrid',
      aiUseStructuredFindings: false,
      requireToolChecksum: true,
      artifactRetentionDays: 14,
      artifactRetentionMaxMb: 4096,
      aiBaseUrl: 'http://127.0.0.1:11434'
    });

    assert.equal(patch.nucleiPath, 'C:\\Tools\\nuclei.exe');
    assert.equal(patch.aiPolicy, 'hybrid');
    assert.equal(patch.artifactRetentionDays, 14);
  });

  await t.test('rejects unknown keys instead of persisting them', () => {
    assert.throws(
      () => validateSettingsPatch({ arbitraryKey: 'value' }),
      /Unsupported setting key/
    );
  });

  await t.test('rejects non-object payloads', () => {
    assert.throws(() => validateSettingsPatch(null), /must be an object/);
    assert.throws(() => validateSettingsPatch([]), /must be an object/);
    assert.throws(() => validateSettingsPatch('nucleiPath=nuclei'), /must be an object/);
  });

  await t.test('rejects wrong types and unsupported enum values', () => {
    assert.throws(() => validateSettingsPatch({ nucleiPath: 42 }), /must be a string/);
    assert.throws(() => validateSettingsPatch({ requireToolChecksum: 'yes' }), /must be a boolean/);
    assert.throws(() => validateSettingsPatch({ aiPolicy: 'anything-goes' }), /unsupported value/);
    assert.throws(() => validateSettingsPatch({ niktoRuntime: 'native' }), /unsupported value/);
  });

  await t.test('rejects out-of-range and fractional retention budgets', () => {
    assert.throws(() => validateSettingsPatch({ artifactRetentionDays: -1 }), /between 0 and 3650/);
    assert.throws(() => validateSettingsPatch({ artifactRetentionDays: 4000 }), /between 0 and 3650/);
    assert.throws(() => validateSettingsPatch({ artifactRetentionMaxMb: 2.5 }), /must be an integer/);
  });

  await t.test('rejects control characters and non-http URLs', () => {
    assert.throws(() => validateSettingsPatch({ nucleiPath: 'C:\\bad\u0000path' }), /control characters/);
    assert.throws(() => validateSettingsPatch({ aiBaseUrl: 'javascript:alert(1)' }), /http or https/);
    assert.throws(() => validateSettingsPatch({ aiBaseUrl: 'not a url' }), /valid URL/);
    assert.doesNotThrow(() => validateSettingsPatch({ aiBaseUrl: '' }));
  });

  await t.test('rejects oversized text and excessive key counts', () => {
    assert.throws(() => validateSettingsPatch({ nucleiPath: 'a'.repeat(5000) }), /maximum length/);
    const oversized = Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`unknown${index}`, 'x']));
    assert.throws(() => validateSettingsPatch(oversized), /Too many settings keys/);
  });
});

test('IPC sender trust validation', async (t) => {
  await t.test('accepts the packaged renderer entry point', () => {
    assert.equal(isTrustedRendererUrl('file:///D:/Projects/recon-app/dist/index.html', ''), true);
    assert.equal(isTrustedRendererUrl('file:///D:/Projects/recon-app/dist/index.html#/settings', ''), true);
  });

  await t.test('rejects other file pages and remote origins in production', () => {
    assert.equal(isTrustedRendererUrl('file:///D:/Projects/recon-app/dist/evil.html', ''), false);
    assert.equal(isTrustedRendererUrl('file:///tmp/index.html', ''), false);
    assert.equal(isTrustedRendererUrl('https://evil.example/dist/index.html', ''), false);
    assert.equal(isTrustedRendererUrl('not-a-url', ''), false);
  });

  await t.test('limits development IPC to the Vite server origin', () => {
    const devUrl = 'http://localhost:5173';
    assert.equal(isTrustedRendererUrl('http://localhost:5173/', devUrl), true);
    assert.equal(isTrustedRendererUrl('http://localhost:5173/#/settings', devUrl), true);
    assert.equal(isTrustedRendererUrl('http://localhost:5174/', devUrl), false);
    assert.equal(isTrustedRendererUrl('http://localhost:5173.evil.example/', devUrl), false);
    assert.equal(isTrustedRendererUrl('file:///D:/Projects/recon-app/dist/index.html', devUrl), false);
  });
});
