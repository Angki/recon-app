import crypto from 'node:crypto';
import { Notification } from 'electron';
import { dbService } from './database';
import { settingsStore } from './settings';
import { auditService, type AuditEventInput } from './audit';
import { logger } from './logger';

export interface ScanFinishedEvent {
  scanId: string;
  target: string;
  status: string;
}

export interface NotificationSettings {
  desktopNotifications: boolean;
  webhookUrl: string;
  webhookSecret: string;
}

export interface ScanCompletionPayload {
  event: 'scan.finished' | 'webhook.test';
  scanId: string;
  target: string;
  status: string;
  startTime?: string;
  endTime?: string;
  findings: {
    total: number;
    bySeverity: Record<string, number>;
  };
  sentAt: string;
}

export interface WebhookDeliveryResult {
  success: boolean;
  statusCode?: number;
  error?: string;
}

interface NotificationDependencies {
  getSettings(): NotificationSettings;
  getScan(scanId: string): { target: string; status: string; startTime?: string; endTime?: string } | null;
  getFindingCounts(scanId: string): Record<string, number>;
  sendDesktop(title: string, body: string): void;
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response>;
  recordAudit(input: AuditEventInput): void;
  now(): number;
}

const WEBHOOK_TIMEOUT_MS = 10_000;

function defaultDependencies(): NotificationDependencies {
  return {
    getSettings: () => {
      const current = settingsStore.get();
      return {
        desktopNotifications: Boolean(current.desktopNotifications),
        webhookUrl: String(current.webhookUrl || ''),
        webhookSecret: String(current.webhookSecret || '')
      };
    },
    getScan: scanId => {
      const scan = dbService.getScanById(scanId) as Record<string, unknown> | null;
      if (!scan) return null;
      return {
        target: String(scan.target || ''),
        status: String(scan.status || 'UNKNOWN'),
        startTime: scan.startTime ? String(scan.startTime) : undefined,
        endTime: scan.endTime ? String(scan.endTime) : undefined
      };
    },
    getFindingCounts: scanId => {
      const rows = dbService.getRawDatabase()
        .prepare('SELECT severity, COUNT(*) AS count FROM findings WHERE scanId = ? GROUP BY severity')
        .all(scanId) as Array<{ severity?: string | null; count: number }>;
      const counts: Record<string, number> = {};
      for (const row of rows) {
        const severity = String(row.severity || 'unknown').toLowerCase();
        counts[severity] = (counts[severity] || 0) + Number(row.count || 0);
      }
      return counts;
    },
    sendDesktop: (title, body) => {
      if (!Notification.isSupported()) return;
      new Notification({ title, body, silent: false }).show();
    },
    fetchImpl: (input, init) => fetch(input, init),
    recordAudit: input => auditService.record(input),
    now: () => Date.now()
  };
}

function iso(now: number): string {
  return new Date(now).toISOString();
}

function auditTarget(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return 'webhook';
  }
}

function statusTitle(status: string): string {
  switch (status) {
    case 'COMPLETED':
      return 'Scan completed';
    case 'DEGRADED':
    case 'PARTIAL':
      return 'Scan completed with coverage gaps';
    case 'FAILED':
      return 'Scan failed';
    case 'STOPPED':
      return 'Scan stopped';
    case 'CANCELLED':
    case 'INTERRUPTED':
      return 'Scan cancelled';
    default:
      return 'Scan finished';
  }
}

export class NotificationService {
  private readonly deps: NotificationDependencies;

  constructor(deps: Partial<NotificationDependencies> = {}) {
    this.deps = { ...defaultDependencies(), ...deps };
  }

  async handleScanFinished(event: ScanFinishedEvent): Promise<void> {
    const settings = this.deps.getSettings();
    if (!settings.desktopNotifications && !settings.webhookUrl.trim()) return;

    const scan = this.deps.getScan(event.scanId);
    const status = scan?.status || event.status;
    const target = scan?.target || event.target;
    let bySeverity: Record<string, number> = {};
    try {
      bySeverity = this.deps.getFindingCounts(event.scanId);
    } catch (err: unknown) {
      logger.warn(`Could not count findings for notification (${event.scanId}): ${err instanceof Error ? err.message : String(err)}`);
    }
    const total = Object.values(bySeverity).reduce((sum, count) => sum + count, 0);

    if (settings.desktopNotifications) {
      try {
        this.deps.sendDesktop(
          statusTitle(status),
          `${target} — ${status} · ${total} finding${total === 1 ? '' : 's'}`
        );
      } catch (err: unknown) {
        logger.warn(`Desktop notification failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const webhookUrl = settings.webhookUrl.trim();
    if (!webhookUrl) return;

    const payload: ScanCompletionPayload = {
      event: 'scan.finished',
      scanId: event.scanId,
      target,
      status,
      startTime: scan?.startTime,
      endTime: scan?.endTime,
      findings: { total, bySeverity },
      sentAt: iso(this.deps.now())
    };
    const result = await this.deliver(webhookUrl, settings.webhookSecret, payload);
    if (!result.success) {
      logger.warn(`Completion webhook failed for ${event.scanId}: ${result.error || 'unknown error'}`);
    }
  }

  async testWebhook(): Promise<WebhookDeliveryResult> {
    const settings = this.deps.getSettings();
    const webhookUrl = settings.webhookUrl.trim();
    if (!webhookUrl) {
      return { success: false, error: 'No webhook URL is configured.' };
    }
    const payload: ScanCompletionPayload = {
      event: 'webhook.test',
      scanId: 'test',
      target: 'https://example.invalid/',
      status: 'TEST',
      findings: { total: 0, bySeverity: {} },
      sentAt: iso(this.deps.now())
    };
    const result = await this.deliver(webhookUrl, settings.webhookSecret, payload);
    return result;
  }

  private async deliver(
    rawUrl: string,
    secret: string,
    payload: ScanCompletionPayload
  ): Promise<WebhookDeliveryResult> {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      this.recordFailure(rawUrl, 'Webhook URL is not a valid URL.');
      return { success: false, error: 'Webhook URL is not a valid URL.' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      this.recordFailure(rawUrl, 'Webhook URL must use http or https.');
      return { success: false, error: 'Webhook URL must use http or https.' };
    }
    if (parsed.username || parsed.password) {
      this.recordFailure(rawUrl, 'Webhook URL must not embed credentials.');
      return { success: false, error: 'Webhook URL must not embed credentials.' };
    }

    const body = JSON.stringify(payload);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'user-agent': 'ReconApp/1.0',
      'x-recon-event': payload.event
    };
    if (secret) {
      headers['x-recon-signature'] = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);
    timer.unref?.();
    try {
      const response = await this.deps.fetchImpl(parsed.toString(), {
        method: 'POST',
        headers,
        body,
        signal: controller.signal
      });
      const success = response.status >= 200 && response.status < 300;
      this.deps.recordAudit({
        category: 'notifications',
        action: 'webhook.deliver',
        target: auditTarget(rawUrl),
        outcome: success ? 'SUCCESS' : 'FAILURE',
        details: { event: payload.event, statusCode: response.status, scanId: payload.scanId }
      });
      return success
        ? { success: true, statusCode: response.status }
        : { success: false, statusCode: response.status, error: `Webhook responded with HTTP ${response.status}.` };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.recordFailure(rawUrl, message, payload);
      return { success: false, error: message };
    } finally {
      clearTimeout(timer);
    }
  }

  private recordFailure(rawUrl: string, message: string, payload?: ScanCompletionPayload): void {
    this.deps.recordAudit({
      category: 'notifications',
      action: 'webhook.deliver',
      target: auditTarget(rawUrl),
      outcome: 'FAILURE',
      details: { event: payload?.event || 'scan.finished', scanId: payload?.scanId, error: message }
    });
  }
}

export const notificationService = new NotificationService();
