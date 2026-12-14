import crypto from 'node:crypto';
import { BrowserWindow } from 'electron';
import { dbService } from './database';
import { scannerService } from './scanner';
import { sanitizeConfigForPersistence } from './scanConfig';
import { logger } from './logger';

export type QueueItemStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'DEGRADED'
  | 'PARTIAL'
  | 'FAILED'
  | 'STOPPED'
  | 'CANCELLED';

export interface ScanQueueItem {
  id: string;
  label: string;
  targetUrl: string;
  config: Record<string, unknown>;
  status: QueueItemStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  scanId?: string;
  error?: string;
  scheduleId?: string;
}

export interface ScanQueueItemPublic extends Omit<ScanQueueItem, 'config'> {
  tools: string[];
}

export interface ScanSchedule {
  id: string;
  label: string;
  targetUrl: string;
  config: Record<string, unknown>;
  intervalMinutes: number;
  enabled: boolean;
  nextRunAt: string;
  lastRunAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SchedulePublic extends Omit<ScanSchedule, 'config'> {
  tools: string[];
}

export interface QueueSnapshot {
  items: ScanQueueItemPublic[];
  schedules: SchedulePublic[];
  runningItemId: string | null;
}

export interface SchedulePersistence {
  list(): ScanSchedule[];
  save(schedule: ScanSchedule): void;
  remove(id: string): void;
}

interface QueueDependencies {
  launch(targetUrl: string, config: Record<string, unknown>): Promise<{ success: boolean; scanId?: string; error?: string }>;
  stop(scanId: string): Promise<{ success: boolean; error?: string }>;
  getScan(scanId: string): { status?: string; target?: string } | null;
  isBusy(): boolean;
  emit(channel: string, payload: unknown): void;
  persistence: SchedulePersistence;
  now(): number;
  pollIntervalMs: number;
  scheduleTickMs: number;
}

const TERMINAL_SCAN_STATUSES = new Set([
  'COMPLETED',
  'DEGRADED',
  'PARTIAL',
  'FAILED',
  'STOPPED',
  'CANCELLED',
  'INTERRUPTED'
]);

const QUEUEABLE_STATUSES = new Set<QueueItemStatus>(['QUEUED', 'RUNNING']);
const MIN_SCHEDULE_INTERVAL = 5;
const MAX_SCHEDULE_INTERVAL = 43_200;
const MAX_PENDING_ITEMS = 50;

function iso(now: number): string {
  return new Date(now).toISOString();
}

function normalizeTargetUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048) {
    throw new Error('Target URL is required and must be shorter than 2048 characters.');
  }
  const candidate = /^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('Target URL is not valid.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Target URL must use http or https.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Target URL must not embed credentials.');
  }
  return parsed.toString();
}

function toolsFromConfig(config: Record<string, unknown>): string[] {
  return Array.isArray(config.tools) ? config.tools.filter((tool): tool is string => typeof tool === 'string') : [];
}

function safeConfig(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Scan configuration must be an object.');
  }
  const sanitized = sanitizeConfigForPersistence(raw as Record<string, unknown>);
  return sanitized;
}

function defaultPersistence(): SchedulePersistence {
  return {
    list: () => {
      const rows = dbService.getRawDatabase()
        .prepare('SELECT * FROM scan_schedules ORDER BY nextRunAt ASC')
        .all() as Array<Record<string, unknown>>;
      return rows.map(row => {
        let config: Record<string, unknown>;
        try {
          config = JSON.parse(String(row.configJson || '{}')) as Record<string, unknown>;
        } catch {
          config = {};
        }
        return {
          id: String(row.id),
          label: String(row.label),
          targetUrl: String(row.targetUrl),
          config,
          intervalMinutes: Number(row.intervalMinutes),
          enabled: Boolean(row.enabled),
          nextRunAt: String(row.nextRunAt),
          lastRunAt: row.lastRunAt ? String(row.lastRunAt) : undefined,
          createdAt: String(row.createdAt),
          updatedAt: String(row.updatedAt)
        };
      });
    },
    save: schedule => {
      dbService.getRawDatabase()
        .prepare(`
          INSERT INTO scan_schedules (id, label, targetUrl, configJson, intervalMinutes, enabled, nextRunAt, lastRunAt, createdAt, updatedAt)
          VALUES (@id, @label, @targetUrl, @configJson, @intervalMinutes, @enabled, @nextRunAt, @lastRunAt, @createdAt, @updatedAt)
          ON CONFLICT(id) DO UPDATE SET
            label = excluded.label,
            targetUrl = excluded.targetUrl,
            configJson = excluded.configJson,
            intervalMinutes = excluded.intervalMinutes,
            enabled = excluded.enabled,
            nextRunAt = excluded.nextRunAt,
            lastRunAt = excluded.lastRunAt,
            updatedAt = excluded.updatedAt
        `)
        .run({
          id: schedule.id,
          label: schedule.label,
          targetUrl: schedule.targetUrl,
          configJson: JSON.stringify(schedule.config),
          intervalMinutes: schedule.intervalMinutes,
          enabled: schedule.enabled ? 1 : 0,
          nextRunAt: schedule.nextRunAt,
          lastRunAt: schedule.lastRunAt ?? null,
          createdAt: schedule.createdAt,
          updatedAt: schedule.updatedAt
        });
    },
    remove: id => {
      dbService.getRawDatabase().prepare('DELETE FROM scan_schedules WHERE id = ?').run(id);
    }
  };
}

function resolveMainWindowContents() {
  const window = BrowserWindow.getAllWindows().find(candidate => !candidate.isDestroyed() && !candidate.webContents.isDestroyed());
  return window?.webContents;
}

function defaultDependencies(): QueueDependencies {
  return {
    launch: async (targetUrl, config) => {
      const sender = resolveMainWindowContents();
      if (!sender) {
        return { success: false, error: 'No application window is available to receive scan events.' };
      }
      return scannerService.startScan(sender, targetUrl, config);
    },
    stop: scanId => scannerService.stopScan(scanId),
    getScan: scanId => {
      const scan = dbService.getScanById(scanId);
      return scan ? { status: String(scan.status), target: String(scan.target) } : null;
    },
    isBusy: () => scannerService.isAnyScanActive(),
    emit: (channel, payload) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
          window.webContents.send(channel, payload);
        }
      }
    },
    persistence: defaultPersistence(),
    now: () => Date.now(),
    pollIntervalMs: 1500,
    scheduleTickMs: 60_000
  };
}

export class ScanQueueService {
  private readonly deps: QueueDependencies;
  private items: ScanQueueItem[] = [];
  private schedules = new Map<string, ScanSchedule>();
  private runningItemId: string | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private scheduleTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private cancelRequested = new Set<string>();

  constructor(deps: Partial<QueueDependencies> = {}) {
    this.deps = { ...defaultDependencies(), ...deps };
    for (const schedule of this.deps.persistence.list()) {
      this.schedules.set(schedule.id, schedule);
    }
  }

  start(): void {
    if (this.scheduleTimer) return;
    this.scheduleTimer = setInterval(() => this.tickSchedules(), this.deps.scheduleTickMs);
    this.scheduleTimer.unref?.();
    this.tickSchedules();
  }

  stop(): void {
    if (this.scheduleTimer) {
      clearInterval(this.scheduleTimer);
      this.scheduleTimer = null;
    }
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  snapshot(): QueueSnapshot {
    return {
      items: this.items.map(item => this.toPublicItem(item)),
      schedules: [...this.schedules.values()]
        .sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt))
        .map(schedule => this.toPublicSchedule(schedule)),
      runningItemId: this.runningItemId
    };
  }

  enqueue(input: { targetUrl: unknown; config: unknown; label?: unknown; scheduleId?: string }): ScanQueueItemPublic {
    const targetUrl = normalizeTargetUrl(input.targetUrl);
    const config = safeConfig(input.config);
    const pending = this.items.filter(item => QUEUEABLE_STATUSES.has(item.status)).length;
    if (pending >= MAX_PENDING_ITEMS) {
      throw new Error(`Queue is full (${MAX_PENDING_ITEMS} pending scans).`);
    }
    const defaultLabel = new URL(targetUrl).hostname;
    const label = typeof input.label === 'string' && input.label.trim()
      ? input.label.trim().slice(0, 120)
      : defaultLabel;

    const now = this.deps.now();
    const item: ScanQueueItem = {
      id: `q_${crypto.randomUUID()}`,
      label,
      targetUrl,
      config,
      status: 'QUEUED',
      createdAt: iso(now),
      scheduleId: input.scheduleId
    };
    this.items.unshift(item);
    this.emitUpdate();
    void this.drain();
    return this.toPublicItem(item);
  }

  async cancel(itemId: string): Promise<{ success: boolean; error?: string }> {
    const item = this.items.find(candidate => candidate.id === itemId);
    if (!item) return { success: false, error: 'Queue item not found.' };
    if (item.status === 'CANCELLED' || item.finishedAt) {
      return { success: false, error: 'This queue item already finished.' };
    }
    this.cancelRequested.add(item.id);
    if (item.status === 'QUEUED') {
      item.status = 'CANCELLED';
      item.finishedAt = iso(this.deps.now());
      this.emitUpdate();
      return { success: true };
    }
    if (item.status === 'RUNNING' && item.scanId) {
      const result = await this.deps.stop(item.scanId);
      if (!result.success) return result;
      this.emitUpdate();
      return { success: true };
    }
    return { success: true };
  }

  clearFinished(): { removed: number } {
    const before = this.items.length;
    this.items = this.items.filter(item => QUEUEABLE_STATUSES.has(item.status));
    const removed = before - this.items.length;
    if (removed > 0) this.emitUpdate();
    return { removed };
  }

  createSchedule(input: {
    label: unknown;
    targetUrl: unknown;
    config: unknown;
    intervalMinutes: unknown;
  }): SchedulePublic {
    const targetUrl = normalizeTargetUrl(input.targetUrl);
    const config = safeConfig(input.config);
    const intervalMinutes = this.validateInterval(input.intervalMinutes);
    const label = typeof input.label === 'string' && input.label.trim()
      ? input.label.trim().slice(0, 120)
      : new URL(targetUrl).hostname;
    const now = this.deps.now();
    const schedule: ScanSchedule = {
      id: `sched_${crypto.randomUUID()}`,
      label,
      targetUrl,
      config,
      intervalMinutes,
      enabled: true,
      nextRunAt: iso(now + intervalMinutes * 60_000),
      createdAt: iso(now),
      updatedAt: iso(now)
    };
    this.schedules.set(schedule.id, schedule);
    this.deps.persistence.save(schedule);
    this.emitUpdate();
    return this.toPublicSchedule(schedule);
  }

  updateSchedule(id: string, patch: { enabled?: unknown; intervalMinutes?: unknown; label?: unknown }): SchedulePublic {
    const schedule = this.schedules.get(id);
    if (!schedule) throw new Error('Schedule not found.');
    const now = this.deps.now();
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== 'boolean') throw new Error('Schedule enabled flag must be a boolean.');
      schedule.enabled = patch.enabled;
      if (patch.enabled) {
        schedule.nextRunAt = iso(now + schedule.intervalMinutes * 60_000);
      }
    }
    if (patch.intervalMinutes !== undefined) {
      schedule.intervalMinutes = this.validateInterval(patch.intervalMinutes);
      schedule.nextRunAt = iso(now + schedule.intervalMinutes * 60_000);
    }
    if (patch.label !== undefined) {
      if (typeof patch.label !== 'string' || !patch.label.trim()) throw new Error('Schedule label is required.');
      schedule.label = patch.label.trim().slice(0, 120);
    }
    schedule.updatedAt = iso(now);
    this.deps.persistence.save(schedule);
    this.emitUpdate();
    return this.toPublicSchedule(schedule);
  }

  deleteSchedule(id: string): { removed: boolean } {
    const removed = this.schedules.delete(id);
    if (removed) {
      this.deps.persistence.remove(id);
      this.emitUpdate();
    }
    return { removed };
  }

  runScheduleNow(id: string): ScanQueueItemPublic {
    const schedule = this.schedules.get(id);
    if (!schedule) throw new Error('Schedule not found.');
    if (!schedule.enabled) throw new Error('Enable the schedule before running it manually.');
    const item = this.enqueue({
      targetUrl: schedule.targetUrl,
      config: schedule.config,
      label: schedule.label,
      scheduleId: schedule.id
    });
    const now = this.deps.now();
    schedule.lastRunAt = iso(now);
    schedule.nextRunAt = iso(now + schedule.intervalMinutes * 60_000);
    schedule.updatedAt = iso(now);
    this.deps.persistence.save(schedule);
    this.emitUpdate();
    return item;
  }

  private validateInterval(raw: unknown): number {
    const value = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < MIN_SCHEDULE_INTERVAL || value > MAX_SCHEDULE_INTERVAL) {
      throw new Error(`Schedule interval must be an integer between ${MIN_SCHEDULE_INTERVAL} and ${MAX_SCHEDULE_INTERVAL} minutes.`);
    }
    return value;
  }

  private tickSchedules(): void {
    const now = this.deps.now();
    let changed = false;
    for (const schedule of this.schedules.values()) {
      if (!schedule.enabled) continue;
      const due = Date.parse(schedule.nextRunAt);
      if (!Number.isFinite(due) || due > now) continue;

      const alreadyQueued = this.items.some(item => item.scheduleId === schedule.id && QUEUEABLE_STATUSES.has(item.status));
      if (!alreadyQueued) {
        try {
          this.enqueue({
            targetUrl: schedule.targetUrl,
            config: schedule.config,
            label: schedule.label,
            scheduleId: schedule.id
          });
          schedule.lastRunAt = iso(now);
        } catch (err: unknown) {
          logger.warn(`Scheduled scan could not be queued for ${schedule.id}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      let next = due;
      do {
        next += schedule.intervalMinutes * 60_000;
      } while (next <= now);
      schedule.nextRunAt = iso(next);
      schedule.updatedAt = iso(now);
      this.deps.persistence.save(schedule);
      changed = true;
    }
    if (changed) this.emitUpdate();
  }

  private async drain(): Promise<void> {
    if (this.runningItemId) return;
    const next = [...this.items].reverse().find(item => item.status === 'QUEUED');
    if (!next) return;
    if (this.deps.isBusy()) {
      if (!this.retryTimer) {
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          void this.drain();
        }, 5000);
        this.retryTimer.unref?.();
      }
      return;
    }

    this.runningItemId = next.id;
    next.status = 'RUNNING';
    next.startedAt = iso(this.deps.now());
    this.emitUpdate();

    try {
      const result = await this.deps.launch(next.targetUrl, next.config);
      if (!result.success || !result.scanId) {
        next.status = 'FAILED';
        next.error = result.error || 'Scan could not be started.';
        next.finishedAt = iso(this.deps.now());
        this.runningItemId = null;
        this.emitUpdate();
        this.scheduleNextDrain();
        return;
      }
      next.scanId = result.scanId;
      this.emitUpdate();
      if (this.cancelRequested.has(next.id)) {
        await this.deps.stop(result.scanId);
      }
      this.pollRunningItem(next);
    } catch (err: unknown) {
      next.status = 'FAILED';
      next.error = err instanceof Error ? err.message : String(err);
      next.finishedAt = iso(this.deps.now());
      this.runningItemId = null;
      this.emitUpdate();
      this.scheduleNextDrain();
    }
  }

  private scheduleNextDrain(): void {
    setTimeout(() => { void this.drain(); }, 0).unref?.();
  }

  private pollRunningItem(item: ScanQueueItem, missingPolls = 0): void {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => {
      if (item.status !== 'RUNNING' || !item.scanId) {
        this.runningItemId = null;
        return;
      }
      const scan = this.deps.getScan(item.scanId);
      if (!scan) {
        if (missingPolls >= 60) {
          item.status = 'FAILED';
          item.error = 'The scan record disappeared before reaching a terminal state.';
          item.finishedAt = iso(this.deps.now());
          this.runningItemId = null;
          this.emitUpdate();
          this.scheduleNextDrain();
          return;
        }
        this.pollRunningItem(item, missingPolls + 1);
        return;
      }
      const status = String(scan.status || '');
      if (TERMINAL_SCAN_STATUSES.has(status)) {
        item.status = this.toQueueStatus(status, this.cancelRequested.has(item.id));
        item.finishedAt = iso(this.deps.now());
        this.cancelRequested.delete(item.id);
        this.runningItemId = null;
        this.emitUpdate();
        this.scheduleNextDrain();
        return;
      }
      this.pollRunningItem(item);
    }, this.deps.pollIntervalMs);
    this.pollTimer.unref?.();
  }

  private toQueueStatus(scanStatus: string, cancelled: boolean): QueueItemStatus {
    if (cancelled && (scanStatus === 'STOPPED' || scanStatus === 'CANCELLED')) return 'CANCELLED';
    switch (scanStatus) {
      case 'COMPLETED':
      case 'DEGRADED':
      case 'PARTIAL':
      case 'FAILED':
      case 'STOPPED':
        return scanStatus;
      case 'CANCELLED':
      case 'INTERRUPTED':
        return 'CANCELLED';
      default:
        return 'FAILED';
    }
  }

  private toPublicItem(item: ScanQueueItem): ScanQueueItemPublic {
    const { config, ...rest } = item;
    return { ...rest, tools: toolsFromConfig(config) };
  }

  private toPublicSchedule(schedule: ScanSchedule): SchedulePublic {
    const { config, ...rest } = schedule;
    return { ...rest, tools: toolsFromConfig(config) };
  }

  private emitUpdate(): void {
    this.deps.emit('queue:updated', this.snapshot());
  }
}

export const scanQueue = new ScanQueueService();
