import test from 'node:test';
import assert from 'node:assert/strict';
import { redactEvidenceText, redactFindingValue } from '../electron/services/reportService';

test('report redaction masks credential headers while preserving request structure', () => {
  const raw = [
    'GET /portal HTTP/1.1',
    'Host: example.com',
    'Authorization: Bearer header.payload.signature',
    'Cookie: session=super-secret; csrftoken=csrf-secret',
    'X-API-Key: api-secret',
    '',
    '{"password":"body-secret","note":"keep me"}'
  ].join('\n');

  const redacted = redactEvidenceText(raw);
  assert.match(redacted, /GET \/portal HTTP\/1\.1/);
  assert.match(redacted, /Host: example\.com/);
  assert.doesNotMatch(redacted, /header\.payload\.signature/);
  assert.doesNotMatch(redacted, /super-secret/);
  assert.doesNotMatch(redacted, /csrf-secret/);
  assert.doesNotMatch(redacted, /api-secret/);
  assert.doesNotMatch(redacted, /body-secret/);
  assert.match(redacted, /keep me/);
});

test('report redaction recursively sanitizes JSON findings and curl commands', () => {
  const finding = {
    name: 'SQL Injection',
    description: 'Boolean-based injection in the id parameter.',
    url: 'https://example.com/item?id=1',
    evidence: { request: 'Authorization: Basic dXNlcjpwYXNz', token: 'raw-token' },
    rawJson: {
      curlCommand: "curl -H 'Authorization: Bearer raw-jwt-token' https://example.com",
      apiKey: 'secret-key'
    }
  };

  const redacted = redactFindingValue(finding) as Record<string, any>;
  assert.equal(redacted.name, 'SQL Injection');
  assert.match(redacted.description, /Boolean-based injection/);
  assert.doesNotMatch(JSON.stringify(redacted), /dXNlcjpwYXNz/);
  assert.doesNotMatch(JSON.stringify(redacted), /raw-token/);
  assert.doesNotMatch(JSON.stringify(redacted), /raw-jwt-token/);
  assert.doesNotMatch(JSON.stringify(redacted), /secret-key/);
});
