import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ScanQueueService,
  type ScanSchedule,
  type SchedulePersistence
} from '../electron/services/scanQueue';

interface HarnessOptions {
  busy?: boolean;
  launch?: (targetUrl: string, config: Record<string, unknown>) => Promise<{ success: boolean; scanId?: string; error?: string }>;
}

function createHarness(options: HarnessOptions = {}) {
  const state = {
    now: Date.parse('2026-10-24T00:00:00.000Z'),
    busy: options.busy ?? false
  };
  const statuses = new Map<string, string>();
  const launches: Array<{ targetUrl: string; config: Record<string, unknown> }> = [];
  const stopped: string[] = [];
  const emitted: Array<{ channel: string; payload: unknown }> = [];
  const saved = new Map<string, ScanSchedule>();
  let sequence = 0;

  const persistence: SchedulePersistence = {
    list: () => [...saved.values()].map(schedule => ({ ...schedule })),
    save: schedule => { saved.set(schedule.id, { ...schedule }); },
    remove: id => { saved.delete(id); }
  };

  const service = new ScanQueueService({
    now: () => state.now,
    pollIntervalMs: 5,
    scheduleTickMs: 60_000,
    isBusy: () => state.busy,
    launch: async (targetUrl, config) => {
      launches.push({ targetUrl, config });
      if (options.launch) return options.launch(targetUrl, config);
      const scanId = `scan-${++sequence}`;
      statuses.set(scanId, 'RUNNING');
      return { success: true, scanId };
    },
    stop: async scanId => {
      stopped.push(scanId);
      return { success: true };
    },
    getScan: scanId => (statuses.has(scanId) ? { status: statuses.get(scanId) } : null),
    emit: (channel, payload) => { emitted.push({ channel, payload }); },
    persistence
  });

  return { service, state, statuses, launches, stopped, emitted, saved };
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function findItem(service: ScanQueueService, label: string) {
  const item = service.snapshot().items.find(candidate => candidate.label === label);
  assert.ok(item, `queue item ${label} should exist`);
  return item;
}

test('scan queue', async t => {
  await t.test('runs queued scans sequentially in enqueue order', async () => {
    const { service, statuses, launches, emitted } = createHarness();

    service.enqueue({ targetUrl: 'https://a.example', config: { tools: ['nuclei'] }, label: 'A' });
    service.enqueue({ targetUrl: 'https://b.example', config: { tools: ['nuclei'] }, label: 'B' });

    await waitFor(() => findItem(service, 'A').status === 'RUNNING', 'A to start');
    assert.equal(findItem(service, 'B').status, 'QUEUED', 'B must wait while A runs');
    assert.equal(launches.length, 1);

    const firstScanId = findItem(service, 'A').scanId;
    assert.ok(firstScanId);
    statuses.set(firstScanId, 'COMPLETED');

    await waitFor(() => findItem(service, 'A').status === 'COMPLETED', 'A to complete');
    await waitFor(() => findItem(service, 'B').status === 'RUNNING', 'B to start');

    const secondScanId = findItem(service, 'B').scanId;
    assert.ok(secondScanId);
    statuses.set(secondScanId, 'COMPLETED');

    await waitFor(() => findItem(service, 'B').status === 'COMPLETED', 'B to complete');
    assert.deepEqual(launches.map(call => call.targetUrl), ['https://a.example/', 'https://b.example/']);
    assert.ok(emitted.some(event => event.channel === 'queue:updated'), 'queue updates are broadcast');
  });

  await t.test('marks a failed launch and advances to the next item', async () => {
    let attempt = 0;
    const { service, launches } = createHarness({
      launch: async () => {
        attempt += 1;
        if (attempt === 1) return { success: false, error: 'spawn failed' };
        return { success: true, scanId: `scan-retry-${attempt}` };
      }
    });

    service.enqueue({ targetUrl: 'https://first.example', config: { tools: ['nuclei'] }, label: 'First' });
    service.enqueue({ targetUrl: 'https://second.example', config: { tools: ['nuclei'] }, label: 'Second' });

    await waitFor(() => findItem(service, 'First').status === 'FAILED', 'first to fail');
    assert.equal(findItem(service, 'First').error, 'spawn failed');
    assert.ok(findItem(service, 'First').finishedAt, 'failed item is finalized');

    await waitFor(() => findItem(service, 'Second').status === 'RUNNING', 'second to start');
    assert.equal(launches.length, 2);
  });

  await t.test('maps a stopped running scan to CANCELLED and calls engine stop', async () => {
    const { service, statuses, stopped } = createHarness();
    service.enqueue({ targetUrl: 'https://stop.example', config: { tools: ['nuclei'] }, label: 'Stop' });
    await waitFor(() => findItem(service, 'Stop').status === 'RUNNING', 'scan to start');

    const scanId = findItem(service, 'Stop').scanId;
    assert.ok(scanId);
    statuses.set(scanId, 'STOPPED');

    const result = await service.cancel(findItem(service, 'Stop').id);
    assert.equal(result.success, true);
    assert.deepEqual(stopped, [scanId]);
    await waitFor(() => findItem(service, 'Stop').status === 'CANCELLED', 'queue item to be cancelled');
    assert.ok(findItem(service, 'Stop').finishedAt);
  });

  await t.test('cancels queued items without launching them', async () => {
    const { service, launches } = createHarness({ busy: true });
    const item = service.enqueue({ targetUrl: 'https://queued.example', config: { tools: ['nuclei'] }, label: 'Queued' });

    const result = await service.cancel(item.id);
    assert.equal(result.success, true);
    assert.equal(findItem(service, 'Queued').status, 'CANCELLED');
    assert.ok(findItem(service, 'Queued').finishedAt);
    assert.equal(launches.length, 0);

    const again = await service.cancel(item.id);
    assert.equal(again.success, false);
    assert.match(again.error || '', /already finished/);
  });

  await t.test('clears finished items but keeps pending ones', async () => {
    const { service } = createHarness({ busy: true });
    const first = service.enqueue({ targetUrl: 'https://one.example', config: { tools: [] }, label: 'One' });
    service.enqueue({ targetUrl: 'https://two.example', config: { tools: [] }, label: 'Two' });
    await service.cancel(first.id);

    const cleared = service.clearFinished();
    assert.equal(cleared.removed, 1);
    assert.deepEqual(service.snapshot().items.map(item => item.label), ['Two']);
  });

  await t.test('queues due schedules once and advances nextRunAt', async () => {
    const { service, state, saved } = createHarness({ busy: true });
    const schedule = service.createSchedule({
      label: 'Nightly',
      targetUrl: 'https://scheduled.example',
      config: { tools: ['nuclei', 'wapiti'], apiKey: 'must-not-persist' },
      intervalMinutes: 5
    });
    assert.equal(schedule.tools.length, 2);
    assert.equal((schedule as Record<string, unknown>).config, undefined, 'config is not exposed');
    const persisted = saved.get(schedule.id);
    assert.ok(persisted);
    assert.equal((persisted.config as Record<string, unknown>).apiKey, undefined, 'secrets are stripped from schedules');

    service.start();
    assert.equal(service.snapshot().items.length, 0, 'not due yet');
    service.stop();

    state.now += 5 * 60_000 + 1000;
    service.start();
    assert.equal(service.snapshot().items.length, 1, 'due schedule enqueues one scan');
    const firstRun = service.snapshot().items[0];
    assert.equal(firstRun.scheduleId, schedule.id);
    assert.ok(service.snapshot().schedules[0].lastRunAt, 'lastRunAt is recorded');
    const nextRunAt = Date.parse(service.snapshot().schedules[0].nextRunAt);
    assert.ok(nextRunAt > state.now, 'nextRunAt moves beyond now');
    service.stop();

    state.now = nextRunAt + 1000;
    service.start();
    assert.equal(service.snapshot().items.length, 1, 'pending item prevents duplicate scheduling');
    const advancedRunAt = Date.parse(service.snapshot().schedules[0].nextRunAt);
    assert.ok(advancedRunAt > state.now, 'nextRunAt advances past missed windows');
    service.stop();

    await service.cancel(firstRun.id);
    state.now = advancedRunAt + 1000;
    service.start();
    assert.equal(service.snapshot().items.length, 2, 'a new run is queued after the previous one cancelled');
    service.stop();
  });

  await t.test('runs a schedule manually and respects the enabled flag', () => {
    const { service } = createHarness({ busy: true });
    const schedule = service.createSchedule({
      label: 'Manual',
      targetUrl: 'https://manual.example',
      config: { tools: ['nuclei'] },
      intervalMinutes: 60
    });

    service.updateSchedule(schedule.id, { enabled: false });
    assert.throws(() => service.runScheduleNow(schedule.id), /Enable the schedule/);

    service.updateSchedule(schedule.id, { enabled: true });
    const item = service.runScheduleNow(schedule.id);
    assert.equal(item.scheduleId, schedule.id);
    assert.ok(service.snapshot().schedules[0].lastRunAt);
    assert.equal(service.snapshot().items.length, 1);
  });

  await t.test('updates interval bounds and deletes schedules', () => {
    const { service, saved } = createHarness();
    const schedule = service.createSchedule({
      label: 'Bounds',
      targetUrl: 'https://bounds.example',
      config: { tools: [] },
      intervalMinutes: 10
    });

    assert.throws(() => service.updateSchedule(schedule.id, { intervalMinutes: 4 }), /between 5 and 43200/);
    assert.throws(() => service.updateSchedule(schedule.id, { intervalMinutes: 43_201 }), /between 5 and 43200/);
    assert.throws(() => service.updateSchedule(schedule.id, { enabled: 'yes' }), /must be a boolean/);

    const updated = service.updateSchedule(schedule.id, { intervalMinutes: 30, label: 'Renamed' });
    assert.equal(updated.intervalMinutes, 30);
    assert.equal(updated.label, 'Renamed');
    assert.equal(saved.get(schedule.id)?.intervalMinutes, 30);

    assert.deepEqual(service.deleteSchedule(schedule.id), { removed: true });
    assert.deepEqual(service.deleteSchedule(schedule.id), { removed: false });
    assert.equal(service.snapshot().schedules.length, 0);
  });

  await t.test('rejects invalid targets, configs, and intervals', () => {
    const { service } = createHarness({ busy: true });

    assert.throws(() => service.enqueue({ targetUrl: '', config: { tools: [] } }), /Target URL is required/);
    assert.throws(() => service.enqueue({ targetUrl: 'https://user:secret@example.com', config: { tools: [] } }), /credentials/);
    assert.throws(() => service.enqueue({ targetUrl: 'javascript:alert(1)', config: { tools: [] } }), /not valid|http or https/);
    assert.throws(() => service.enqueue({ targetUrl: `https://${'a'.repeat(2048)}.example`, config: { tools: [] } }), /2048/);
    assert.throws(() => service.enqueue({ targetUrl: 'https://example.com', config: null }), /must be an object/);
    assert.throws(() => service.enqueue({ targetUrl: 'https://example.com', config: [] }), /must be an object/);

    assert.throws(
      () => service.createSchedule({ label: 'x', targetUrl: 'https://example.com', config: { tools: [] }, intervalMinutes: 4 }),
      /between 5 and 43200/
    );
    assert.throws(
      () => service.createSchedule({ label: 'x', targetUrl: 'https://example.com', config: { tools: [] }, intervalMinutes: 5.5 }),
      /integer/
    );
    assert.throws(
      () => service.createSchedule({ label: 'x', targetUrl: 'https://example.com', config: { tools: [] }, intervalMinutes: Number.NaN }),
      /integer/
    );
  });

  await t.test('refuses to grow the pending queue past its cap', () => {
    const { service } = createHarness({ busy: true });
    for (let index = 0; index < 50; index += 1) {
      service.enqueue({ targetUrl: `https://cap-${index}.example`, config: { tools: [] }, label: `cap-${index}` });
    }
    assert.throws(
      () => service.enqueue({ targetUrl: 'https://overflow.example', config: { tools: [] }, label: 'overflow' }),
      /Queue is full/
    );
  });
});
