import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAuthHeader, sanitizeConfigForPersistence } from '../electron/services/scanConfig';

test('parseAuthHeader handles bearer tokens and named headers', () => {
  assert.deepEqual(parseAuthHeader('Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature'), {
    Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature'
  });
  assert.deepEqual(parseAuthHeader('X-API-Key: super-secret'), {
    'X-API-Key': 'super-secret'
  });
  assert.deepEqual(parseAuthHeader(''), {});
  assert.deepEqual(parseAuthHeader(undefined), {});
});

test('sanitizeConfigForPersistence strips credentials without touching scan options', () => {
  const original = {
    tools: ['nuclei', 'wapiti'],
    target: 'https://example.com',
    authProfileId: 'profile-1',
    resolvedAuthHeader: 'Bearer super-secret-token',
    token: 'raw-jwt',
    password: 'hunter2',
    apiKey: 'abc123',
    scope: { allowedDomains: ['example.com'] }
  };

  const sanitized = sanitizeConfigForPersistence(original);

  assert.deepEqual(sanitized, {
    tools: ['nuclei', 'wapiti'],
    target: 'https://example.com',
    authProfileId: 'profile-1',
    scope: { allowedDomains: ['example.com'] }
  });
  assert.equal(original.resolvedAuthHeader, 'Bearer super-secret-token');
  assert.equal(original.token, 'raw-jwt');
});
