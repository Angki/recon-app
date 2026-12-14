import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRetryPlan, describeRetryEngines, type RetryScanRecord } from '../electron/services/scanRetry';

function scan(overrides: Partial<RetryScanRecord> = {}): RetryScanRecord {
  return {
    scanId: 'scan-original',
    target: 'https://target.example/',
    status: 'PARTIAL',
    config: {
      tools: ['nuclei', 'wapiti', 'nikto'],
      executionMode: 'pipeline',
      scope: { id: 'scope-1', allowlistDomains: ['target.example'] }
    },
    engineStatuses: {
      nuclei: { status: 'COMPLETED' },
      wapiti: { status: 'FAILED' },
      nikto: { status: 'SKIPPED' }
    },
    ...overrides
  };
}

test('retry planning', async t => {
  await t.test('selects only engines without fully completed coverage', () => {
    const source = scan();
    const plan = buildRetryPlan(source);

    assert.equal(plan.sourceScanId, 'scan-original');
    assert.equal(plan.targetUrl, 'https://target.example/');
    assert.deepEqual(plan.tools, ['wapiti', 'nikto']);
    assert.deepEqual(plan.config.tools, ['wapiti', 'nikto']);
    assert.equal(plan.config.retryOf, 'scan-original');
    assert.deepEqual(plan.config.retriedEngines, ['wapiti', 'nikto']);
    assert.equal(plan.config.executionMode, 'pipeline');
    assert.deepEqual(plan.config.scope, source.config.scope, 'scope is preserved');
    assert.deepEqual(source.config.tools, ['nuclei', 'wapiti', 'nikto'], 'source config is not mutated');
  });

  await t.test('treats degraded, stopped, and missing statuses as incomplete', () => {
    const plan = buildRetryPlan(scan({
      config: { tools: ['nuclei', 'wapiti', 'nikto', 'dalfox', 'zap'] },
      engineStatuses: {
        nuclei: { status: 'COMPLETED' },
        wapiti: { status: 'DEGRADED' },
        nikto: { status: 'STOPPED' },
        dalfox: { status: 'INTERRUPTED' }
      }
    }));
    assert.deepEqual(plan.tools, ['wapiti', 'nikto', 'dalfox', 'zap'], 'engines that never ran are retried too');
  });

  await t.test('deduplicates requested engines', () => {
    const plan = buildRetryPlan(scan({
      config: { tools: ['wapiti', 'wapiti', 'nikto'] },
      engineStatuses: { wapiti: { status: 'FAILED' }, nikto: { status: 'COMPLETED' } }
    }));
    assert.deepEqual(plan.tools, ['wapiti']);
  });

  await t.test('falls back to recorded engine statuses for legacy scans', () => {
    const plan = buildRetryPlan(scan({
      config: {},
      engineStatuses: {
        nuclei: { status: 'COMPLETED' },
        wapiti: { status: 'FAILED' }
      }
    }));
    assert.deepEqual(plan.tools, ['wapiti']);
  });

  await t.test('refuses when every requested engine completed', () => {
    assert.throws(
      () => buildRetryPlan(scan({
        config: { tools: ['nuclei'] },
        engineStatuses: { nuclei: { status: 'COMPLETED' } }
      })),
      /nothing to retry/
    );
  });

  await t.test('refuses to retry a scan that is still running', () => {
    assert.throws(() => buildRetryPlan(scan({ status: 'RUNNING' })), /Wait for the scan to finish/);
    assert.throws(() => buildRetryPlan(scan({ status: 'QUEUED' })), /Wait for the scan to finish/);
  });

  await t.test('refuses when no engine information exists', () => {
    assert.throws(
      () => buildRetryPlan(scan({ config: {}, engineStatuses: {} })),
      /did not record which engines/
    );
  });

  await t.test('describes every requested engine for the confirmation UI', () => {
    assert.deepEqual(describeRetryEngines(scan()), [
      { tool: 'nuclei', status: 'COMPLETED' },
      { tool: 'wapiti', status: 'FAILED' },
      { tool: 'nikto', status: 'SKIPPED' }
    ]);
    assert.deepEqual(
      describeRetryEngines(scan({ config: { tools: ['zap'] }, engineStatuses: {} })),
      [{ tool: 'zap', status: 'NOT_RUN' }]
    );
  });
});
