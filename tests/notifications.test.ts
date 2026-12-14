import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { NotificationService, type NotificationSettings } from '../electron/services/notifications';
import { validateSettingsPatch } from '../electron/services/settings';
import type { AuditEventInput } from '../electron/services/audit';

interface FetchCall {
  url: string;
  init?: RequestInit;
}

function createHarness(options: {
  settings?: Partial<NotificationSettings>;
  scan?: { target: string; status: string; startTime?: string; endTime?: string } | null;
  responseStatus?: number;
  fetchError?: Error;
} = {}) {
  const settings: NotificationSettings = {
    desktopNotifications: false,
    webhookUrl: '',
    webhookSecret: '',
    ...options.settings
  };
  const desktop: Array<{ title: string; body: string }> = [];
  const fetchCalls: FetchCall[] = [];
  const audit: AuditEventInput[] = [];

  const service = new NotificationService({
    getSettings: () => ({ ...settings }),
    getScan: () => options.scan === undefined
      ? { target: 'https://target.example/', status: 'COMPLETED', startTime: '2026-10-24T01:00:00.000Z', endTime: '2026-10-24T01:05:00.000Z' }
      : options.scan,
    getFindingCounts: scanId => (scanId === 'scan-1' ? { high: 2, low: 1 } : {}),
    sendDesktop: (title, body) => { desktop.push({ title, body }); },
    fetchImpl: async (url, init) => {
      fetchCalls.push({ url, init });
      if (options.fetchError) throw options.fetchError;
      return new Response('ok', { status: options.responseStatus ?? 200 });
    },
    recordAudit: input => { audit.push(input); },
    now: () => Date.parse('2026-10-24T02:00:00.000Z')
  });

  return { service, settings, desktop, fetchCalls, audit };
}

test('scan notification dispatch', async t => {
  await t.test('does nothing when both delivery channels are disabled', async () => {
    const { service, desktop, fetchCalls, audit } = createHarness();
    await service.handleScanFinished({ scanId: 'scan-1', target: 'https://target.example/', status: 'COMPLETED' });
    assert.equal(desktop.length, 0);
    assert.equal(fetchCalls.length, 0);
    assert.equal(audit.length, 0);
  });

  await t.test('shows a desktop notification with the finding summary', async () => {
    const { service, desktop, fetchCalls } = createHarness({
      settings: { desktopNotifications: true }
    });
    await service.handleScanFinished({ scanId: 'scan-1', target: 'https://target.example/', status: 'COMPLETED' });

    assert.equal(desktop.length, 1);
    assert.equal(desktop[0].title, 'Scan completed');
    assert.match(desktop[0].body, /target\.example/);
    assert.match(desktop[0].body, /COMPLETED/);
    assert.match(desktop[0].body, /3 findings/);
    assert.equal(fetchCalls.length, 0);
  });

  await t.test('labels scans that finish with coverage gaps', async () => {
    const { service, desktop } = createHarness({
      settings: { desktopNotifications: true },
      scan: { target: 'https://gaps.example/', status: 'PARTIAL' }
    });
    await service.handleScanFinished({ scanId: 'scan-1', target: 'https://gaps.example/', status: 'PARTIAL' });
    assert.equal(desktop[0].title, 'Scan completed with coverage gaps');
  });

  await t.test('falls back to the emitted event when the scan record is gone', async () => {
    const { service, desktop } = createHarness({
      settings: { desktopNotifications: true },
      scan: null
    });
    await service.handleScanFinished({ scanId: 'scan-1', target: 'https://gone.example/', status: 'FAILED' });
    assert.equal(desktop[0].title, 'Scan failed');
    assert.match(desktop[0].body, /gone\.example/);
  });

  await t.test('posts a signed JSON payload to the configured webhook', async () => {
    const { service, fetchCalls, audit } = createHarness({
      settings: {
        webhookUrl: 'https://hooks.example.com/recon?channel=security',
        webhookSecret: 'signing-secret'
      }
    });
    await service.handleScanFinished({ scanId: 'scan-1', target: 'https://target.example/', status: 'COMPLETED' });

    assert.equal(fetchCalls.length, 1);
    const call = fetchCalls[0];
    assert.equal(call.url, 'https://hooks.example.com/recon?channel=security');
    assert.equal(call.init?.method, 'POST');
    const headers = call.init?.headers as Record<string, string>;
    assert.equal(headers['content-type'], 'application/json');
    assert.equal(headers['x-recon-event'], 'scan.finished');

    const body = String(call.init?.body);
    const expected = `sha256=${crypto.createHmac('sha256', 'signing-secret').update(body).digest('hex')}`;
    assert.equal(headers['x-recon-signature'], expected);

    const payload = JSON.parse(body);
    assert.equal(payload.event, 'scan.finished');
    assert.equal(payload.scanId, 'scan-1');
    assert.equal(payload.status, 'COMPLETED');
    assert.equal(payload.findings.total, 3);
    assert.deepEqual(payload.findings.bySeverity, { high: 2, low: 1 });
    assert.equal(payload.sentAt, '2026-10-24T02:00:00.000Z');

    assert.equal(audit.length, 1);
    assert.equal(audit[0].outcome, 'SUCCESS');
    assert.equal(audit[0].target, 'https://hooks.example.com/recon', 'query strings are stripped from audit targets');
  });

  await t.test('records a failed audit entry for non-2xx webhook responses', async () => {
    const { service, audit } = createHarness({
      settings: { webhookUrl: 'https://hooks.example.com/recon' },
      responseStatus: 503
    });
    await service.handleScanFinished({ scanId: 'scan-1', target: 'https://target.example/', status: 'COMPLETED' });

    assert.equal(audit.length, 1);
    assert.equal(audit[0].outcome, 'FAILURE');
    assert.equal((audit[0].details as Record<string, unknown>).statusCode, 503);
  });

  await t.test('swallows fetch errors and records the failure', async () => {
    const { service, audit } = createHarness({
      settings: { webhookUrl: 'https://hooks.example.com/recon' },
      fetchError: new Error('connect ECONNREFUSED')
    });
    await assert.doesNotReject(service.handleScanFinished({ scanId: 'scan-1', target: 'https://target.example/', status: 'COMPLETED' }));
    assert.equal(audit.length, 1);
    assert.equal(audit[0].outcome, 'FAILURE');
    assert.match(String((audit[0].details as Record<string, unknown>).error), /ECONNREFUSED/);
  });

  await t.test('rejects unsupported webhook URLs without sending them', async () => {
    for (const webhookUrl of ['ftp://hooks.example.com/recon', 'not-a-url', 'https://user:pass@hooks.example.com/recon']) {
      const { service, fetchCalls, audit } = createHarness({ settings: { webhookUrl } });
      await service.handleScanFinished({ scanId: 'scan-1', target: 'https://target.example/', status: 'COMPLETED' });
      assert.equal(fetchCalls.length, 0, `${webhookUrl} must not be fetched`);
      assert.equal(audit.length, 1);
      assert.equal(audit[0].outcome, 'FAILURE');
    }
  });

  await t.test('sends a synthetic test payload', async () => {
    const { service, fetchCalls } = createHarness({
      settings: { webhookUrl: 'https://hooks.example.com/recon' }
    });
    const result = await service.testWebhook();
    assert.equal(result.success, true);
    assert.equal(result.statusCode, 200);
    const payload = JSON.parse(String(fetchCalls[0].init?.body));
    assert.equal(payload.event, 'webhook.test');
    assert.equal(payload.scanId, 'test');
  });

  await t.test('test webhook fails when no URL is configured', async () => {
    const { service, fetchCalls } = createHarness();
    const result = await service.testWebhook();
    assert.equal(result.success, false);
    assert.match(result.error || '', /No webhook URL/);
    assert.equal(fetchCalls.length, 0);
  });
});

test('notification settings validation', async t => {
  await t.test('accepts webhook configuration', () => {
    const patch = validateSettingsPatch({
      desktopNotifications: true,
      webhookUrl: 'https://hooks.example.com/recon',
      webhookSecret: 'not-printed'
    });
    assert.equal(patch.desktopNotifications, true);
    assert.equal(patch.webhookUrl, 'https://hooks.example.com/recon');
  });

  await t.test('rejects invalid webhook URLs and credential embedding', () => {
    assert.throws(() => validateSettingsPatch({ webhookUrl: 'javascript:alert(1)' }), /must use http or https/);
    assert.throws(() => validateSettingsPatch({ webhookUrl: 'not a url' }), /must be a valid URL/);
    assert.throws(() => validateSettingsPatch({ webhookUrl: 'https://user:pass@hooks.example.com/' }), /must not embed credentials/);
    assert.throws(() => validateSettingsPatch({ desktopNotifications: 'true' }), /must be a boolean/);
  });
});
