import { ipcMain, shell, dialog, BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import path from 'path';
import { scannerService } from './services/scanner';
export { scannerService };
import { storage } from './services/storage';
import { settingsStore, validateSettingsPatch } from './services/settings';
import { isTrustedRendererUrl } from './services/platform/ipcSecurity';
import { aiService } from './services/aiService';
import { dependencyService, DEPENDENCIES } from './services/dependencyManager';
import { toolManager } from './services/toolManager';
import { endpointInventory } from './services/endpointInventory';
import { RequestWorkspace, type RequestDefinition } from './services/workspace/requestWorkspace';
import { authService } from './services/workspace/authService';
import { ScopeEnforcer, type EngagementScope } from './services/workspace/scopeEnforcement';
import { auditService, type AuditOutcome } from './services/audit';
import { scanQueue } from './services/scanQueue';
import { notificationService } from './services/notifications';
import { buildRetryPlan, describeRetryEngines, type RetryScanRecord } from './services/scanRetry';
import { findingsImportService, MAX_IMPORT_BYTES, type ImportFormat } from './services/findingsImport';
import { riskEnrichmentService } from './services/risk/riskEnrichment';
import { riskTrendService } from './services/risk/riskTrend';
import { screenshotService } from './services/screenshotService';
import { wordlistService } from './services/wordlistService';
import { updateService } from './services/updateService';

import { preflightSmoke } from './services/platform/preflightSmoke';
import { processLock } from './services/platform/processLock';

export function validateExternalUrl(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new Error('URL must be a non-empty string');
  }
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Invalid protocol '${parsed.protocol}'. Only http: and https: protocols are permitted.`);
  }
  return parsed.toString();
}

const AUTH_PROFILE_TYPES = new Set(['bearer', 'basic', 'apiKey', 'cookie', 'custom']);

function clampInteger(raw: unknown, fallback: number, min: number, max: number): number {
  const numeric = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(numeric)));
}

function requireScanId(raw: unknown): string {
  if (typeof raw !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(raw)) {
    throw new Error('Invalid scanId');
  }
  return raw;
}

function requireText(raw: unknown, label: string, maxLength: number): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > maxLength) {
    throw new Error(`Invalid ${label}.`);
  }
  return raw;
}

interface AuditMeta {
  action: string;
  category: string;
  target?: string;
  details?: Record<string, unknown>;
}

function auditTarget(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw) return undefined;
  try {
    const parsed = new URL(raw);
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString().slice(0, 500);
  } catch {
    return raw.slice(0, 500);
  }
}

async function audited<T>(
  meta: AuditMeta,
  run: () => Promise<T> | T,
  options?: { summarize?: (result: T) => Record<string, unknown> | undefined; isSuccess?: (result: T) => boolean }
): Promise<T> {
  try {
    const result = await run();
    const isSuccess = options?.isSuccess ? options.isSuccess(result) : true;
    auditService.record({
      ...meta,
      outcome: (isSuccess ? 'SUCCESS' : 'FAILURE') as AuditOutcome,
      details: { ...(meta.details || {}), ...(options?.summarize ? options.summarize(result) : {}) }
    });
    return result;
  } catch (error: unknown) {
    auditService.record({
      ...meta,
      outcome: 'FAILURE',
      details: { ...(meta.details || {}), error: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500) }
    });
    throw error;
  }
}

export function validateAuthProfileInput(raw: unknown): Parameters<typeof authService.createProfile>[0] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Auth profile payload must be an object.');
  }
  const input = raw as Record<string, unknown>;

  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 120) {
    throw new Error('Auth profile name must be between 1 and 120 characters.');
  }

  const type = typeof input.type === 'string' ? input.type : '';
  if (!AUTH_PROFILE_TYPES.has(type)) {
    throw new Error(`Unsupported auth profile type '${type}'.`);
  }

  const rawSecret = typeof input.rawSecret === 'string' ? input.rawSecret : '';
  if (!rawSecret || rawSecret.length > 16_384) {
    throw new Error('Auth secret must be between 1 and 16384 characters.');
  }

  const result: Parameters<typeof authService.createProfile>[0] = {
    name,
    type: type as Parameters<typeof authService.createProfile>[0]['type'],
    rawSecret
  };

  if (input.headerName !== undefined && input.headerName !== null && input.headerName !== '') {
    if (typeof input.headerName !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(input.headerName)) {
      throw new Error('Auth header name must contain only letters, numbers, and hyphens.');
    }
    result.headerName = input.headerName;
  }

  if (input.expiresAt !== undefined && input.expiresAt !== null && input.expiresAt !== '') {
    if (typeof input.expiresAt !== 'string' || Number.isNaN(Date.parse(input.expiresAt))) {
      throw new Error('Auth profile expiry must be a valid date.');
    }
    result.expiresAt = new Date(input.expiresAt).toISOString();
  }

  if (input.sessionHealthCheck !== undefined && input.sessionHealthCheck !== null) {
    if (typeof input.sessionHealthCheck !== 'object' || Array.isArray(input.sessionHealthCheck)) {
      throw new Error('Session health check must be an object.');
    }
    const health = input.sessionHealthCheck as Record<string, unknown>;
    const endpointUrl = typeof health.endpointUrl === 'string' ? health.endpointUrl : '';
    const parsedUrl = validateExternalUrl(endpointUrl);
    const expectedStatus = health.expectedStatus === undefined ? 200 : Number(health.expectedStatus);
    if (!Number.isInteger(expectedStatus) || expectedStatus < 100 || expectedStatus > 599) {
      throw new Error('Session health check expected status must be between 100 and 599.');
    }
    const timeoutMs = health.timeoutMs === undefined ? 5000 : Number(health.timeoutMs);
    if (!Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) {
      throw new Error('Session health check timeout must be between 100 and 30000 ms.');
    }
    result.sessionHealthCheck = { endpointUrl: parsedUrl, expectedStatus, timeoutMs };
  }

  return result;
}

function assertTrustedIpcSender(event: IpcMainInvokeEvent): void {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame || !isTrustedRendererUrl(frame.url)) {
    throw new Error('IPC request rejected: sender is not the trusted application window.');
  }
}

export function registerIpcHandlers() {
  if (!ipcMain || typeof ipcMain.handle !== 'function') return;

  // Every handler is wrapped so rogue frames, navigations, or injected content cannot
  // reach privileged main-process APIs.
  const register = (channel: string, listener: Parameters<typeof ipcMain.handle>[1]) => {
    ipcMain.handle(channel, (event, ...args) => {
      assertTrustedIpcSender(event);
      return listener(event, ...args);
    });
  };

  // Unified Tool Engine Handlers
  register('tools:get-health', async () => {
    return await toolManager.getHealthMatrix();
  });

  register('tools:update-single', async (event, toolName: string) => {
    requireText(toolName, 'tool name', 128);
    if (scannerService.isAnyScanActive()) {
      auditService.record({ category: 'tools', action: 'tool.update', target: toolName, outcome: 'DENIED', details: { reason: 'scan-active' } });
      event.sender.send('tools:update-progress', { 
        tool: toolName, 
        message: '[-] Cannot update tools while a scan is actively running. Please wait for the scan to finish or stop it first.' 
      });
      return false;
    }
    return await audited(
      { category: 'tools', action: 'tool.update', target: toolName },
      () => toolManager.updateTool(toolName, event.sender),
      { isSuccess: result => result !== false, summarize: result => ({ updated: Boolean(result) }) }
    );
  });

  register('tools:update-all', async (event) => {
    if (scannerService.isAnyScanActive()) {
      auditService.record({ category: 'tools', action: 'tool.update_all', outcome: 'DENIED', details: { reason: 'scan-active' } });
      event.sender.send('tools:update-progress', { 
        tool: 'ALL', 
        message: '[-] Cannot update tools while a scan is actively running. Please wait for the scan to finish or stop it first.' 
      });
      return;
    }
    return await audited(
      { category: 'tools', action: 'tool.update_all' },
      () => toolManager.updateAll(event.sender)
    );
  });

  // Legacy Tools Update
  register('tools:update', async (event) => {
    if (scannerService.isAnyScanActive()) {
      event.sender.send('tools:update-progress', { 
        tool: 'ALL', 
        message: '[-] Cannot update tools while a scan is actively running. Please wait for the scan to finish or stop it first.' 
      });
      return;
    }
    return await toolManager.updateAll(event.sender);
  });

  register('tools:preflight-smoke', async (_event, toolId: string) => {
    requireText(toolId, 'tool identifier', 128);
    return await preflightSmoke.evaluateStatus(toolId);
  });

  register('tools:rollback', (_event, toolName: string) => {
    requireText(toolName, 'tool name', 128);
    return audited(
      { category: 'tools', action: 'tool.rollback', target: toolName },
      () => toolManager.rollbackTool(toolName),
      { isSuccess: result => result !== false, summarize: result => ({ rolledBack: Boolean(result) }) }
    );
  });

  register('tools:uninstall', (event, toolName: string) => {
    requireText(toolName, 'tool name', 128);
    return audited(
      { category: 'tools', action: 'tool.uninstall', target: toolName },
      () => toolManager.uninstallTool(toolName, event.sender),
      { isSuccess: result => result !== false, summarize: result => ({ uninstalled: Boolean(result) }) }
    );
  });

  register('tools:is-locked', (_event, toolName: string) => {
    requireText(toolName, 'tool name', 128);
    return processLock.isToolLocked(toolName);
  });

  register('dependency:check', async () => {
    return DEPENDENCIES.map(tool => ({
      name: tool.name,
      isInstalled: dependencyService.isInstalled(tool.name),
      requiresManual: !!tool.requiresManual
    }));
  });

  register('dependency:installAll', async (event) => {
    await audited(
      { category: 'tools', action: 'tool.install_all' },
      () => dependencyService.checkAndInstallAll(event.sender)
    );
    return { success: true };
  });

  register('scan:start', async (event, targetUrl, config) => {
    if (typeof targetUrl !== 'string' || !targetUrl.trim() || targetUrl.length > 2048) {
      throw new Error('Invalid scan target URL.');
    }
    if (config !== undefined && (!config || typeof config !== 'object' || Array.isArray(config))) {
      throw new Error('Invalid scan configuration.');
    }
    return await audited(
      { category: 'scan', action: 'scan.start', target: auditTarget(targetUrl) },
      () => scannerService.startScan(event.sender, targetUrl, config),
      {
        isSuccess: result => result.success !== false,
        summarize: result => ({
          scanId: result.scanId,
          error: result.success === false ? result.error : undefined,
          tools: Array.isArray(config?.tools) ? config.tools.length : undefined
        })
      }
    );
  });

  register('scan:stop', async (event, scanId) => {
    requireScanId(scanId);
    return await audited(
      { category: 'scan', action: 'scan.stop', target: typeof scanId === 'string' ? scanId.slice(0, 120) : undefined },
      () => scannerService.stopScan(scanId),
      { isSuccess: result => result.success !== false }
    );
  });

  register('scan:retryPlan', async (_event, scanId) => {
    const id = requireScanId(scanId);
    const { dbService } = await import('./services/database');
    const scan = dbService.getScanById(id);
    if (!scan) throw new Error('Scan not found.');
    const record = scan as unknown as RetryScanRecord;
    buildRetryPlan(record);
    return {
      sourceScanId: id,
      targetUrl: String(scan.target || ''),
      engines: describeRetryEngines(record)
    };
  });

  register('scan:retryStart', async (event, scanId) => {
    const id = requireScanId(scanId);
    const { dbService } = await import('./services/database');
    const scan = dbService.getScanById(id);
    if (!scan) throw new Error('Scan not found.');
    const plan = buildRetryPlan(scan as unknown as RetryScanRecord);
    const result = await scannerService.startScan(event.sender, plan.targetUrl, plan.config);
    auditService.record({
      category: 'scan',
      action: 'scan.retry',
      target: auditTarget(plan.targetUrl),
      outcome: result.success === false ? 'FAILURE' : 'SUCCESS',
      details: {
        sourceScanId: id,
        retriedTools: plan.tools,
        scanId: result.scanId,
        error: result.success === false ? result.error : undefined
      }
    });
    return result;
  });

  // Scan Queue & Recurring Monitoring
  register('queue:list', () => scanQueue.snapshot());

  register('queue:enqueue', async (_event, targetUrl, config, label) => {
    return await audited(
      { category: 'queue', action: 'queue.enqueue', target: auditTarget(targetUrl) },
      () => scanQueue.enqueue({ targetUrl, config, label }),
      { summarize: item => ({ queueItemId: item.id, tools: item.tools.length }) }
    );
  });

  register('queue:cancel', async (_event, itemId) => {
    requireText(itemId, 'queue item identifier', 80);
    return await audited(
      { category: 'queue', action: 'queue.cancel', target: itemId },
      () => scanQueue.cancel(itemId),
      { isSuccess: result => result.success }
    );
  });

  register('queue:clear', async () => {
    return await audited(
      { category: 'queue', action: 'queue.clear' },
      () => scanQueue.clearFinished(),
      { summarize: result => ({ removed: result.removed }) }
    );
  });

  register('schedule:create', async (_event, input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid schedule payload.');
    return await audited(
      { category: 'queue', action: 'schedule.create', target: auditTarget(input.targetUrl), details: { intervalMinutes: input.intervalMinutes } },
      () => scanQueue.createSchedule({
        label: input.label,
        targetUrl: input.targetUrl,
        config: input.config,
        intervalMinutes: input.intervalMinutes
      }),
      { summarize: schedule => ({ scheduleId: schedule.id }) }
    );
  });

  register('schedule:update', async (_event, scheduleId, patch) => {
    requireText(scheduleId, 'schedule identifier', 80);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Invalid schedule update.');
    return await audited(
      { category: 'queue', action: 'schedule.update', target: scheduleId },
      () => scanQueue.updateSchedule(scheduleId, {
        enabled: patch.enabled,
        intervalMinutes: patch.intervalMinutes,
        label: patch.label
      })
    );
  });

  register('schedule:delete', async (_event, scheduleId) => {
    requireText(scheduleId, 'schedule identifier', 80);
    return await audited(
      { category: 'queue', action: 'schedule.delete', target: scheduleId },
      () => scanQueue.deleteSchedule(scheduleId),
      { isSuccess: result => result.removed }
    );
  });

  register('schedule:runNow', async (_event, scheduleId) => {
    requireText(scheduleId, 'schedule identifier', 80);
    return await audited(
      { category: 'queue', action: 'schedule.run_now', target: scheduleId },
      () => scanQueue.runScheduleNow(scheduleId),
      { summarize: item => ({ queueItemId: item.id }) }
    );
  });

  // Storage and History
  register('inventory:list', (_event, scanId, options) => endpointInventory.list(requireScanId(scanId), options));
  register('inventory:prepare', (_event, reference, tool) => {
    if (!reference || typeof reference !== 'object' || Array.isArray(reference)) throw new Error('Invalid workflow reference.');
    if (tool !== undefined && typeof tool !== 'string') throw new Error('Invalid workflow tool.');
    return endpointInventory.draft(reference, tool);
  });
  register('inventory:runs', (_event, scanId) => endpointInventory.runs(requireScanId(scanId)));
  register('storage:getHistory', async () => {
    return storage.getHistory();
  });

  register('storage:getHistoryPage', async (_event, options?: { page?: unknown; limit?: unknown; search?: unknown; status?: unknown }) => {
    const { dbService } = await import('./services/database');
    const page = clampInteger(options?.page, 1, 1, 100_000);
    const limit = clampInteger(options?.limit, 25, 1, 200);
    const search = typeof options?.search === 'string' ? options.search.slice(0, 200) : '';
    const status = typeof options?.status === 'string' ? options.status.slice(0, 40) : '';
    return dbService.getHistoryPage({ page, limit, search, status });
  });

  register('storage:getScan', async (_event, scanId: string) => {
    if (!scanId || typeof scanId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(scanId)) throw new Error('Invalid scanId');
    const { dbService } = await import('./services/database');
    return dbService.getScanById(scanId);
  });

  register('screenshots:list', (_event, scanId) => {
    return screenshotService.list(requireScanId(scanId));
  });

  register('screenshots:data', async (_event, scanId, screenshotId) => {
    const id = clampInteger(screenshotId, 0, 1, 1_000_000_000);
    if (id <= 0) throw new Error('Invalid screenshot id.');
    return screenshotService.readScreenshot(requireScanId(scanId), id);
  });

  register('screenshots:capture', async (_event, scanId) => {
    const id = requireScanId(scanId);
    return await audited(
      { category: 'evidence', action: 'screenshot.capture', target: id },
      () => screenshotService.captureForScan(id, { force: true }),
      { summarize: result => ({ captured: result.captured, failed: result.failed, eligible: result.eligible, skipped: result.skipped }), isSuccess: result => result.failed === 0 }
    );
  });

  register('storage:getFindingsPaginated', async (event, scanId, options) => {
    const { dbService } = await import('./services/database');
    const safeOptions = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
    return dbService.getFindingsPaginated(requireScanId(scanId), {
      page: clampInteger(safeOptions.page, 1, 1, 100_000),
      limit: clampInteger(safeOptions.limit, 100, 1, 500),
      severity: typeof safeOptions.severity === 'string' ? safeOptions.severity.slice(0, 40) : undefined,
      scanner: typeof safeOptions.scanner === 'string' ? safeOptions.scanner.slice(0, 80) : undefined,
      search: typeof safeOptions.search === 'string' ? safeOptions.search.slice(0, 200) : undefined
    });
  });

  register('findings:import', async (_event, input: { scanId?: unknown; format?: unknown; content?: unknown; sourceName?: unknown }) => {
    const scanId = requireScanId(input?.scanId);
    const format = input?.format as ImportFormat;
    if (format !== 'json' && format !== 'csv') throw new Error("Import format must be 'json' or 'csv'.");
    if (typeof input?.content !== 'string' || input.content.trim() === '') throw new Error('Import content is empty.');
    if (Buffer.byteLength(input.content, 'utf8') > MAX_IMPORT_BYTES) {
      throw new Error(`Import content exceeds the ${Math.round(MAX_IMPORT_BYTES / 1024 / 1024)} MB limit.`);
    }
    const sourceName = typeof input.sourceName === 'string' && input.sourceName.trim()
      ? input.sourceName.trim().slice(0, 120)
      : 'external';
    return await audited(
      { category: 'findings', action: 'findings.import', target: scanId, details: { format, sourceName } },
      () => findingsImportService.import({ scanId, format, content: input.content as string, sourceName }),
      { summarize: result => ({ inserted: result.inserted, duplicates: result.duplicates, skipped: result.skipped }) }
    );
  });

  // Findings triage & baseline differential
  register('triage:set', async (_event, input: { fingerprint?: unknown; status?: unknown; reason?: unknown; actor?: unknown; expiresAt?: unknown }) => {
    const allowedStatuses = ['open', 'false_positive', 'accepted_risk', 'fixed'];
    const fingerprint = typeof input?.fingerprint === 'string' ? input.fingerprint.trim() : '';
    if (!/^[a-f0-9]{64}$/i.test(fingerprint)) throw new Error('Invalid finding fingerprint');
    const status = typeof input?.status === 'string' ? input.status : '';
    if (!allowedStatuses.includes(status)) throw new Error(`Invalid triage status: ${status}`);

    const reason = typeof input?.reason === 'string' ? input.reason.trim().slice(0, 1000) : undefined;
    const actor = typeof input?.actor === 'string' ? input.actor.trim().slice(0, 120) : undefined;
    let expiresAt: string | undefined;
    if (input?.expiresAt) {
      if (typeof input.expiresAt !== 'string' || Number.isNaN(new Date(input.expiresAt).getTime())) {
        throw new Error('Invalid triage expiry timestamp');
      }
      expiresAt = new Date(input.expiresAt).toISOString();
    }

    const { dbService } = await import('./services/database');
    const decision = await audited(
      { category: 'findings', action: 'triage.set', target: fingerprint, details: { status, expiresAt } },
      () => {
        dbService.setTriageDecision(fingerprint, status, reason, actor, expiresAt);
        return dbService.getTriageDecisions(fingerprint)[0];
      }
    );
    return decision;
  });

  register('triage:list', async (_event, scanId?: string) => {
    const { dbService } = await import('./services/database');
    if (scanId === undefined || scanId === null) return dbService.getTriageDecisions();
    if (typeof scanId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(scanId)) throw new Error('Invalid scanId');
    return dbService.getTriageDecisionsForScan(scanId);
  });

  register('baseline:candidates', async (_event, currentScanId: string) => {
    if (typeof currentScanId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(currentScanId)) throw new Error('Invalid scanId');
    const { dbService } = await import('./services/database');
    return dbService.getBaselineCandidates(currentScanId);
  });

  register('baseline:compare', async (_event, currentScanId: string, baselineScanId: string) => {
    const isScanId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]+$/.test(value);
    if (!isScanId(currentScanId) || !isScanId(baselineScanId)) throw new Error('Invalid scanId');
    if (currentScanId === baselineScanId) throw new Error('Baseline scan must differ from the current scan');
    const { dbService } = await import('./services/database');
    return dbService.compareWithBaseline(currentScanId, baselineScanId);
  });

  register('storage:openFolder', async (event, scanId: string) => {
    if (!scanId || typeof scanId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(scanId)) {
      throw new Error(`Invalid scanId: path traversal or invalid characters detected`);
    }
    storage.openFolder(scanId);
  });

  register('storage:deleteScan', async (event, scanId: string) => {
    if (typeof scanId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(scanId)) {
      throw new Error('Invalid scanId');
    }
    return await audited(
      { category: 'storage', action: 'scan.delete', target: scanId },
      () => storage.deleteScan(scanId),
      { isSuccess: result => result !== false }
    );
  });

  register('storage:clearAllScans', async () => {
    return await audited(
      { category: 'storage', action: 'scan.clear_all' },
      () => storage.clearAllScans(),
      { isSuccess: result => result !== false }
    );
  });

  // Report Exports
  register('report:export', async (event, scanId: string, format: 'html' | 'md' | 'json' | 'sarif' | 'pdf' | 'csv') => {
    if (!scanId || typeof scanId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(scanId)) {
      throw new Error(`Invalid scanId`);
    }
    if (!['html', 'md', 'json', 'sarif', 'pdf', 'csv'].includes(format)) {
      throw new Error(`Unsupported report format: ${String(format)}`);
    }
    return await audited(
      { category: 'report', action: 'report.export', target: scanId, details: { format } },
      async () => {
        const { reportService } = await import('./services/reportService');
        let filePath: string;
        if (format === 'html') {
          filePath = await reportService.generateHtmlReport(scanId);
        } else if (format === 'pdf') {
          filePath = await reportService.generatePdfReport(scanId);
        } else if (format === 'md') {
          filePath = await reportService.generateMarkdownReport(scanId);
        } else if (format === 'sarif') {
          filePath = await reportService.exportSarifReport(scanId);
        } else if (format === 'csv') {
          filePath = await reportService.exportCsvReport(scanId);
        } else {
          filePath = await reportService.exportJsonReport(scanId);
        }
        return { success: true, filePath };
      },
      { summarize: result => ({ file: result.filePath.split(/[\\/]/).pop() }) }
    );
  });

  register('report:getStats', async (event, scanId: string) => {
    if (!scanId || typeof scanId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(scanId)) {
      throw new Error(`Invalid scanId`);
    }
    const { reportService } = await import('./services/reportService');
    const data = await reportService.compileReportData(scanId);
    const metrics = reportService.calculateStats(data.findings, data.status, data.toolsUsed, data.toolStatuses);
    return {
      ...data,
      metrics
    };
  });

  // Settings — masked for renderer safety
  register('settings:get', async () => {
    return settingsStore.getPublic();
  });

  register('settings:save', async (event, settings) => {
    const patch = validateSettingsPatch(settings);
    const changedKeys = Object.keys(patch).slice(0, 100);
    return await audited(
      { category: 'settings', action: 'settings.save', target: 'application-settings', details: { changedKeys } },
      () => settingsStore.save(patch)
    );
  });

  register('notification:testWebhook', async () => notificationService.testWebhook());

  // Managed wordlists
  register('wordlists:list', async () => wordlistService.list());

  register('wordlists:import', async event => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    const options = {
      title: 'Import wordlist',
      buttonLabel: 'Import',
      properties: ['openFile' as const],
      filters: [
        { name: 'Wordlists', extensions: ['txt', 'lst', 'wordlist'] },
        { name: 'All files', extensions: ['*'] }
      ]
    };
    const selection = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    if (selection.canceled || selection.filePaths.length === 0) {
      return { canceled: true as const };
    }
    const source = selection.filePaths[0];
    const imported = await audited(
      {
        category: 'wordlist',
        action: 'wordlist.import',
        target: path.basename(source).slice(0, 200)
      },
      () => wordlistService.importFile(source),
      {
        summarize: wordlist => ({ name: wordlist.name, entries: wordlist.entries, bytes: wordlist.bytes }),
        isSuccess: wordlist => wordlist.usable
      }
    );
    return { canceled: false as const, imported, ...wordlistService.list() };
  });

  register('wordlists:setActive', async (_event, name: unknown) => {
    if (name !== null && name !== undefined && name !== '' && typeof name !== 'string') {
      throw new Error('Invalid wordlist name.');
    }
    const target = typeof name === 'string' && name !== '' ? name.slice(0, 120) : null;
    return await audited(
      { category: 'wordlist', action: 'wordlist.activate', target: target || 'bundled' },
      () => wordlistService.setActive(target),
      {
        summarize: result => ({ activePath: result.activePath }),
        isSuccess: result => Boolean(result.activePath)
      }
    );
  });

  register('wordlists:delete', async (_event, name: unknown) => {
    if (typeof name !== 'string') throw new Error('Invalid wordlist name.');
    return await audited(
      { category: 'wordlist', action: 'wordlist.delete', target: name.slice(0, 120) },
      () => wordlistService.remove(name),
      { summarize: result => ({ remaining: result.wordlists.length }) }
    );
  });

  register('wordlists:openFolder', async () => {
    const dir = wordlistService.ensureDirectory();
    await shell.openPath(dir);
    return dir;
  });

  // Risk trend and exploit intelligence (EPSS / CISA KEV)
  register('risk:getTargets', async () => riskTrendService.listTargets(50));

  register('risk:getTrend', async (_event, options?: { target?: unknown; limit?: unknown }) => {
    const safe = options && typeof options === 'object' && !Array.isArray(options)
      ? options as Record<string, unknown>
      : {};
    const target = typeof safe.target === 'string' ? safe.target.trim().slice(0, 2_048) : undefined;
    const limit = clampInteger(safe.limit, 15, 3, 30);
    return riskTrendService.getTrend({ target, limit });
  });

  register('risk:refresh', async (_event, target?: unknown) => {
    const safeTarget = typeof target === 'string' && target.trim() ? target.trim().slice(0, 2_048) : undefined;
    const cves = riskTrendService.collectCves(safeTarget);
    return await audited(
      {
        category: 'risk',
        action: 'enrichment.refresh',
        target: safeTarget || 'all-recent-scans',
        details: { requestedCves: cves.length }
      },
      () => riskEnrichmentService.refresh(cves),
      {
        summarize: result => ({
          updated: result.updated,
          epssCount: result.epssCount,
          kevCount: result.kevCount,
          error: result.error
        }),
        isSuccess: result => result.success
      }
    );
  });

  // AI Service
  register('ai:analyzeLogs', async (event, logs, prompt) => {
    if (typeof logs !== 'string' || logs.length > 2_000_000) throw new Error('Invalid log payload.');
    if (typeof prompt !== 'string' || prompt.length > 8_000) throw new Error('Invalid analysis prompt.');
    return await aiService.analyzeLogs(event.sender, logs, prompt);
  });

  register('ai:getOllamaModels', async (event, customBaseUrl?: string) => {
    return await aiService.getLocalOllamaModels(customBaseUrl);
  });

  register('ai:testConnection', async (event, provider?: string, customBaseUrl?: string) => {
    return await aiService.testConnection(provider, customBaseUrl);
  });

  register('ai:analyzeScan', async (event, scanId: string, preset: string, customPrompt?: string) => {
    return await aiService.analyzeScan(event.sender, requireScanId(scanId), requireText(preset, 'AI preset', 80), customPrompt);
  });

  register('ai:chatCopilot', async (event, scanId: string, history: Array<{ role: 'user' | 'assistant'; content: string }>, message: string) => {
    if (!Array.isArray(history) || history.some(item => !item || typeof item !== 'object' || typeof item.content !== 'string')) {
      throw new Error('Invalid chat history.');
    }
    return await aiService.chatCopilot(event.sender, requireScanId(scanId), history, requireText(message, 'chat message', 8_000));
  });

  register('ai:getAnalyses', async (event, scanId: string) => {
    const { dbService } = await import('./services/database');
    return dbService.getAiAnalyses(requireScanId(scanId));
  });

  register('ai:getLatestAnalysis', async (event, scanId: string, preset?: string) => {
    const { dbService } = await import('./services/database');
    if (preset !== undefined && typeof preset !== 'string') throw new Error('Invalid AI preset.');
    return dbService.getLatestAiAnalysis(requireScanId(scanId), preset);
  });


  // System Diagnostics & Operational Logging
  register('system:getDiagnostics', async () => {
    const { logger } = await import('./services/logger');
    return logger.getDiagnosticsSummary();
  });

  register('system:getRecentLogs', async (event, maxLines?: number) => {
    const { logger } = await import('./services/logger');
    return logger.getRecentLogs(clampInteger(maxLines, 200, 1, 2_000));
  });

  // Database Backup & Retention
  register('db:createBackup', async () => {
    const { BackupManager } = await import('./services/db/backup');
    const { dbService } = await import('./services/database');
    const backupManager = new BackupManager();
    return await audited(
      { category: 'database', action: 'backup.create' },
      () => backupManager.createBackup(dbService.getRawDatabase()),
      { summarize: result => ({ file: result.backupPath.split(/[\\/]/).pop(), sizeBytes: result.sizeBytes }) }
    );
  });

  register('db:listBackups', async () => {
    const { BackupManager } = await import('./services/db/backup');
    const backupManager = new BackupManager();
    return backupManager.listBackups();
  });

  register('db:enforceRetention', async (event, maxDays?: number, maxTotalBytes?: number) => {
    const { BackupManager } = await import('./services/db/backup');
    const backupManager = new BackupManager();
    const safeDays = maxDays === undefined ? undefined : clampInteger(maxDays, 30, 1, 3_650);
    const safeBytes = maxTotalBytes === undefined ? undefined : clampInteger(maxTotalBytes, 0, 0, 1_099_511_627_776);
    return await audited(
      { category: 'database', action: 'backup.enforce_retention', details: { maxDays: safeDays, maxTotalBytes: safeBytes } },
      () => backupManager.enforceRetention(safeDays, safeBytes),
      { summarize: result => ({ deletedFiles: result.deletedFiles, reclaimedBytes: result.reclaimedBytes }) }
    );
  });

  register('db:restoreBackup', async (_event, filename: string) => {
    if (typeof filename !== 'string' || !/^[A-Za-z0-9._-]+\.sqlite$/.test(filename)) {
      throw new Error('Invalid backup filename. Only .sqlite files from the backup directory can be restored.');
    }
    if (scannerService.isAnyScanActive()) {
      auditService.record({ category: 'database', action: 'backup.restore', target: filename, outcome: 'DENIED', details: { reason: 'scan-active' } });
      throw new Error('Cannot restore the database while a scan is running. Stop all scans first.');
    }
    const { BackupManager } = await import('./services/db/backup');
    const { dbService } = await import('./services/database');
    const backupManager = new BackupManager();
    const backupDir = path.resolve(backupManager.getBackupDir());
    const candidate = path.resolve(backupDir, filename);
    const relative = path.relative(backupDir, candidate);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('Backup path escapes the managed backup directory.');
    }
    return await audited(
      { category: 'database', action: 'backup.restore', target: filename },
      () => dbService.restoreFromBackup(candidate),
      { summarize: result => ({
        scanCount: result.scanCount,
        findingCount: result.findingCount,
        safetyBackup: result.safetyBackupPath.split(/[\\/]/).pop()
      }) }
    );
  });

  // Audit Trail
  register('audit:list', async (_event, options?: { page?: unknown; limit?: unknown; category?: unknown; action?: unknown }) => {
    const page = clampInteger(options?.page, 1, 1, 100_000);
    const limit = clampInteger(options?.limit, 25, 1, 200);
    const category = typeof options?.category === 'string' ? options.category.slice(0, 80) : '';
    const action = typeof options?.action === 'string' ? options.action.slice(0, 120) : '';
    return auditService.list({ page, limit, category, action });
  });

  register('audit:categories', async () => {
    return auditService.distinctCategories();
  });

  // Scan artifact storage maintenance
  register('maintenance:getStorageUsage', async () => {
    const { artifactRetention } = await import('./services/artifactRetention');
    return artifactRetention.getUsage();
  });

  register('maintenance:enforceRetention', async () => {
    const { artifactRetention } = await import('./services/artifactRetention');
    return await audited(
      { category: 'storage', action: 'artifact.enforce_retention' },
      () => artifactRetention.enforce(),
      { summarize: result => ({
        scansPruned: result.scansPruned,
        removedFiles: result.removedFiles,
        freedBytes: result.freedBytes
      }) }
    );
  });

  // Shell — restricted strictly to validated http/https URLs
  register('shell:openExternal', async (event, url: string) => {
    const safeUrl = validateExternalUrl(url);
    await shell.openExternal(safeUrl);
  });

  // Request Workspace & Dataflow IPC
  register('workspace:importRawHttp', (event, rawText: string, defaultHost?: string) => {
    if (typeof rawText !== 'string') throw new Error('Raw HTTP payload must be a string.');
    if (defaultHost !== undefined && (typeof defaultHost !== 'string' || defaultHost.length > 255)) {
      throw new Error('Invalid default host.');
    }
    return RequestWorkspace.importRawHttp(rawText, defaultHost);
  });

  register('workspace:importHar', (event, harContent: string) => {
    if (typeof harContent !== 'string') throw new Error('HAR payload must be a string.');
    return RequestWorkspace.importHar(harContent);
  });

  register('workspace:importOpenApi', (event, specContent: string, defaultBaseUrl?: string) => {
    if (typeof specContent !== 'string') throw new Error('OpenAPI payload must be a string.');
    if (defaultBaseUrl !== undefined && defaultBaseUrl !== '') validateExternalUrl(defaultBaseUrl);
    return RequestWorkspace.importOpenApi(specContent, defaultBaseUrl);
  });

  register('workspace:inspectParameters', (event, req: RequestDefinition) => {
    if (!req || typeof req !== 'object' || Array.isArray(req)) throw new Error('Invalid request definition.');
    return RequestWorkspace.inspectParameters(req);
  });

  register('workspace:buildToolPreview', (event, tool: string, req: RequestDefinition, authHeader?: string) => {
    if (!req || typeof req !== 'object' || Array.isArray(req)) throw new Error('Invalid request definition.');
    if (authHeader !== undefined && (typeof authHeader !== 'string' || authHeader.length > 16_384)) {
      throw new Error('Invalid authorization header.');
    }
    return RequestWorkspace.buildSafePreview(requireText(tool, 'workspace tool', 64), req, authHeader);
  });

  // Auth Profile & Vault IPC
  register('auth:listProfiles', async () => {
    const { ensureAuthProfilesLoaded } = await import('./services/workspace/authVault');
    await ensureAuthProfilesLoaded();
    return authService.listProfiles().map(profile => authService.getPublicProfile(profile));
  });

  register('auth:createProfile', async (event, params: unknown) => {
    const input = validateAuthProfileInput(params);
    const { ensureAuthProfilesLoaded, persistAuthProfiles } = await import('./services/workspace/authVault');
    await ensureAuthProfilesLoaded();
    return await audited(
      { category: 'auth', action: 'profile.create', target: input.name, details: { type: input.type, hasHealthCheck: Boolean(input.sessionHealthCheck) } },
      async () => {
        const profile = authService.createProfile(input);
        try {
          await persistAuthProfiles();
        } catch (error) {
          authService.removeProfile(profile.id);
          throw error;
        }
        return authService.getPublicProfile(profile);
      },
      { summarize: profile => ({ profileId: profile.id }) }
    );
  });

  register('auth:deleteProfile', async (event, profileId: string) => {
    if (typeof profileId !== 'string' || !/^auth_[A-Za-z0-9-]{1,64}$/.test(profileId)) {
      throw new Error('Invalid auth profile identifier.');
    }
    const { ensureAuthProfilesLoaded, persistAuthProfiles } = await import('./services/workspace/authVault');
    await ensureAuthProfilesLoaded();
    return await audited(
      { category: 'auth', action: 'profile.delete', target: profileId },
      async () => {
        const removed = authService.removeProfile(profileId);
        if (removed) await persistAuthProfiles();
        return removed;
      },
      { isSuccess: removed => removed }
    );
  });

  register('auth:validateSession', async (event, profileId: string) => {
    if (typeof profileId !== 'string' || !/^auth_[A-Za-z0-9-]{1,64}$/.test(profileId)) {
      throw new Error('Invalid auth profile identifier.');
    }
    const { ensureAuthProfilesLoaded } = await import('./services/workspace/authVault');
    await ensureAuthProfilesLoaded();
    const profile = authService.getProfile(profileId);
    if (!profile) throw new Error(`Profile ${profileId} not found`);
    return await audited(
      { category: 'auth', action: 'profile.validate', target: profile.name },
      async () => {
        const result = await authService.validateSessionForLaunch(profile);
        // The resolved header contains the raw secret and must never cross the IPC boundary.
        return { valid: result.valid, profileName: profile.name };
      },
      { isSuccess: result => result.valid }
    );
  });

  // Scope Enforcement IPC
  register('scope:evaluateUrl', (event, url: string, scope: EngagementScope) => {
    if (typeof url !== 'string' || !url || url.length > 2048) throw new Error('Invalid scope URL.');
    if (!scope || typeof scope !== 'object' || Array.isArray(scope)) throw new Error('Invalid engagement scope.');
    return ScopeEnforcer.isUrlInScope(url, scope);
  });

  // Docker Desktop Orchestration & Status
  register('docker:getStatus', async () => {
    const { dockerService } = await import('./services/platform/dockerService');
    return dockerService.getStatus();
  });

  register('docker:start', async () => {
    const { dockerService } = await import('./services/platform/dockerService');
    return dockerService.ensureDockerReady();
  });

  // App Version
  register('app:getVersion', () => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { app } = require('electron');
      return app?.getVersion ? app.getVersion() : '1.0.0';
    } catch {
      return '1.0.0';
    }
  });

  // Application update readiness — manual, check-only, never auto-installs
  register('update:getBuildInfo', async () => {
    return updateService.getBuildInfo(settingsStore.get().updateFeedUrl);
  });

  register('update:check', async () => {
    return await audited(
      { category: 'update', action: 'update.check', target: 'application' },
      () => updateService.checkForUpdates(settingsStore.get().updateFeedUrl),
      {
        summarize: result => ({
          status: result.status,
          currentVersion: result.currentVersion,
          latestVersion: result.latestVersion
        }),
        isSuccess: result => result.status === 'UP_TO_DATE' || result.status === 'UPDATE_AVAILABLE'
      }
    );
  });
}

// Auto-register when running in main process
if (ipcMain && typeof ipcMain.handle === 'function') {
  registerIpcHandlers();
}
