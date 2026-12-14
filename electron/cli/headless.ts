import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_TOOLS,
  EXIT_COMPLETED,
  EXIT_INCOMPLETE,
  EXIT_INTERNAL,
  EXIT_INTERRUPTED,
  EXIT_TIMEOUT,
  EXIT_USAGE,
  HEADLESS_HELP,
  displayTarget,
  exitCodeForScanResult,
  isTerminalScanStatus,
  parseHeadlessArgs,
  validateScopeObject,
  validateToolList,
  type HeadlessOptions,
  type HeadlessReportFormat
} from './args';
import type { EngagementScope } from '../services/workspace/scopeEnforcement';

const HEARTBEAT_INTERVAL_MS = 30_000;
const STOP_REQUEST_TIMEOUT_MS = 10_000;
const STOP_GRACE_MS = 15_000;

export interface HeadlessCliContext {
  version: string;
  cwd?: string;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

interface CliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

export type HeadlessScanEvent =
  | { kind: 'status'; scanId: string; scanner: string; status: string; reason?: string }
  | { kind: 'output'; scanId: string; scanner: string; message: string; outputType?: string }
  | { kind: 'stats'; scanId: string; stats: Record<string, Record<string, number>> };

export interface HeadlessSender {
  isDestroyed(): boolean;
  send(channel: string, payload: unknown): void;
}

export interface TerminalWaitOptions {
  scanId: string;
  timeoutMs: number;
  subscribe: (listener: (event: { scanId: string; status: string }) => void) => () => void;
  readStatus: (scanId: string) => string | null;
  requestStop: (reason: string) => Promise<void>;
  signal?: AbortSignal;
  pollIntervalMs?: number;
  stopGraceMs?: number;
  requestStopTimeoutMs?: number;
  onNotice?: (message: string) => void;
}

export interface TerminalWaitResult {
  status: string | null;
  timedOut: boolean;
  interrupted: boolean;
}

interface AuditRecorder {
  record(input: {
    action: string;
    category: string;
    target?: string;
    outcome?: 'SUCCESS' | 'FAILURE' | 'DENIED';
    actor?: string;
    details?: Record<string, unknown>;
  }): void;
}

interface ReportGenerator {
  generateHtmlReport(scanId: string): Promise<string>;
  generateMarkdownReport(scanId: string): Promise<string>;
  exportJsonReport(scanId: string): Promise<string>;
  exportSarifReport(scanId: string): Promise<string>;
  exportCsvReport(scanId: string): Promise<string>;
  generatePdfReport(scanId: string): Promise<string>;
}

function writeLine(stream: NodeJS.WriteStream, line: string): void {
  stream.write(line.endsWith('\n') ? line : `${line}\n`);
}

function truncate(value: string, max: number): string {
  const clean = String(value || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}...` : clean;
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function withTimeout(promise: Promise<unknown>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      promise.then(() => undefined),
      new Promise<void>(resolve => {
        timer = setTimeout(resolve, timeoutMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createHeadlessSender(onEvent: (event: HeadlessScanEvent) => void): HeadlessSender {
  return {
    isDestroyed: () => false,
    send(channel: string, payload: unknown) {
      if (!payload || typeof payload !== 'object') return;
      const data = payload as Record<string, unknown>;
      const scanId = typeof data.scanId === 'string' ? data.scanId : '';

      if (channel === 'scan:status' && typeof data.scanner === 'string' && typeof data.status === 'string') {
        onEvent({
          kind: 'status',
          scanId,
          scanner: data.scanner,
          status: data.status,
          ...(typeof data.reason === 'string' ? { reason: data.reason } : {})
        });
        return;
      }

      if (channel === 'scan:output' && typeof data.scanner === 'string' && typeof data.message === 'string') {
        onEvent({
          kind: 'output',
          scanId,
          scanner: data.scanner,
          message: data.message,
          ...(typeof data.type === 'string' ? { outputType: data.type } : {})
        });
        return;
      }

      if (channel === 'scan:stats' && data.stats && typeof data.stats === 'object') {
        onEvent({
          kind: 'stats',
          scanId,
          stats: data.stats as Record<string, Record<string, number>>
        });
      }
    }
  };
}

function formatStats(stats: Record<string, Record<string, number>>): string {
  const entries = Object.entries(stats).map(([scanner, counters]) => {
    const parts = Object.entries(counters)
      .filter(([, value]) => typeof value === 'number' && value > 0)
      .map(([name, value]) => `${name}:${value}`);
    return `${scanner}(${parts.join(', ') || '0'})`;
  });
  return truncate(entries.join(' | ') || 'waiting for engine output', 500);
}

function buildProgressReporter(options: HeadlessOptions, stderr: (line: string) => void): (event: HeadlessScanEvent) => void {
  let lastStatus = '';
  let lastHeartbeatAt = 0;

  return (event: HeadlessScanEvent) => {
    if (options.quiet) return;
    if (event.kind === 'status') {
      const key = `${event.scanner}:${event.status}`;
      if (key === lastStatus) return;
      lastStatus = key;
      const reason = event.reason ? ` - ${truncate(event.reason, 300)}` : '';
      stderr(`[${event.scanner}] ${event.status}${reason}`);
      return;
    }

    if (event.kind === 'output') {
      const message = event.message.trim();
      if (!message) return;
      if (event.scanner === 'system') {
        stderr(truncate(`[system] ${message}`, 1000));
      } else if (options.verbose) {
        stderr(truncate(`[${event.scanner}] ${message}`, 500));
      }
      return;
    }

    const now = Date.now();
    if (now - lastHeartbeatAt < HEARTBEAT_INTERVAL_MS) return;
    lastHeartbeatAt = now;
    stderr(`[progress] ${formatStats(event.stats)}`);
  };
}

export async function waitForScanTerminal(options: TerminalWaitOptions): Promise<TerminalWaitResult> {
  const pollIntervalMs = Math.max(25, options.pollIntervalMs ?? 250);
  const stopGraceMs = Math.max(pollIntervalMs, options.stopGraceMs ?? STOP_GRACE_MS);
  const stopRequestTimeoutMs = Math.max(pollIntervalMs, options.requestStopTimeoutMs ?? STOP_REQUEST_TIMEOUT_MS);

  let settled = false;
  let stopKind: 'timeout' | 'interrupt' | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let unsubscribe: (() => void) | null = null;
  let abortListener: (() => void) | null = null;
  let resolvePromise: (result: TerminalWaitResult) => void = () => {};

  const promise = new Promise<TerminalWaitResult>(resolve => {
    resolvePromise = resolve;
  });

  const cleanup = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
    if (abortListener && options.signal) {
      options.signal.removeEventListener('abort', abortListener);
      abortListener = null;
    }
  };

  const finish = (status: string | null, timedOut: boolean, interrupted: boolean) => {
    if (settled) return;
    settled = true;
    cleanup();
    resolvePromise({ status, timedOut, interrupted });
  };

  unsubscribe = options.subscribe(event => {
    if (event.scanId !== options.scanId) return;
    if (!isTerminalScanStatus(event.status)) return;
    finish(event.status, stopKind === 'timeout', stopKind === 'interrupt');
  });

  const initial = options.readStatus(options.scanId);
  if (initial && isTerminalScanStatus(initial)) {
    finish(initial, false, false);
    return promise;
  }

  const triggerStop = async (kind: 'timeout' | 'interrupt') => {
    if (settled || stopKind) return;
    stopKind = kind;
    options.onNotice?.(
      kind === 'timeout'
        ? `Scan exceeded the ${Math.round(options.timeoutMs / 1000)}s timeout; stopping...`
        : 'Interrupt received; stopping scan...'
    );

    const reason = kind === 'timeout'
      ? 'Headless scan exceeded the configured timeout.'
      : 'Headless scan interrupted by the operator.';

    try {
      await withTimeout(options.requestStop(reason), stopRequestTimeoutMs);
    } catch (error: unknown) {
      options.onNotice?.(`Stop request failed: ${truncate(error instanceof Error ? error.message : String(error), 300)}`);
    }

    const deadline = Date.now() + stopGraceMs;
    while (!settled && Date.now() < deadline) {
      await delay(pollIntervalMs);
      if (settled) return;
      const status = options.readStatus(options.scanId);
      if (status && isTerminalScanStatus(status)) {
        finish(status, kind === 'timeout', kind === 'interrupt');
        return;
      }
    }

    if (!settled) {
      finish(options.readStatus(options.scanId), kind === 'timeout', kind === 'interrupt');
    }
  };

  timer = setTimeout(() => {
    void triggerStop('timeout');
  }, Math.max(1, options.timeoutMs));

  if (options.signal) {
    abortListener = () => {
      void triggerStop('interrupt');
    };
    if (options.signal.aborted) {
      void triggerStop('interrupt');
    } else {
      options.signal.addEventListener('abort', abortListener, { once: true });
    }
  }

  return promise;
}

interface JsonObjectReadResult {
  value?: Record<string, unknown>;
  error?: string;
}

function readJsonObjectFile(filePath: string, label: string): JsonObjectReadResult {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return { error: `${label} path is not a file: ${filePath}` };
    if (stat.size > 1024 * 1024) return { error: `${label} file exceeds the 1 MiB limit.` };
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return { error: `${label} file is not valid JSON.` };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { error: `${label} file must contain a JSON object.` };
    }
    return { value: parsed as Record<string, unknown> };
  } catch (error: unknown) {
    return { error: `Could not read ${label} file: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function generateReport(reportService: ReportGenerator, format: HeadlessReportFormat, scanId: string): Promise<string> {
  switch (format) {
    case 'html':
      return reportService.generateHtmlReport(scanId);
    case 'md':
      return reportService.generateMarkdownReport(scanId);
    case 'json':
      return reportService.exportJsonReport(scanId);
    case 'sarif':
      return reportService.exportSarifReport(scanId);
    case 'csv':
      return reportService.exportCsvReport(scanId);
    case 'pdf':
      return reportService.generatePdfReport(scanId);
  }
}

function copyReportToOutput(source: string, outputPath: string): string {
  const resolvedOutput = path.resolve(outputPath);
  if (path.resolve(source) === resolvedOutput) return source;
  fs.mkdirSync(path.dirname(resolvedOutput), { recursive: true });
  fs.copyFileSync(source, resolvedOutput);
  return resolvedOutput;
}

function formatDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.round(durationMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

function recordAudit(audit: AuditRecorder, input: Parameters<AuditRecorder['record']>[0]): void {
  try {
    audit.record(input);
  } catch {
    // Audit persistence must never change the scan outcome.
  }
}

function summarizeEngineStatuses(statuses: Record<string, string> | undefined): string {
  if (!statuses) return '';
  return Object.entries(statuses)
    .map(([engine, status]) => `${engine} ${status}`)
    .join(', ');
}

export async function runHeadlessCli(argv: readonly string[], context: HeadlessCliContext): Promise<number> {
  const io: CliIo = {
    stdout: context.stdout ?? (line => writeLine(process.stdout, line)),
    stderr: context.stderr ?? (line => writeLine(process.stderr, line))
  };

  const parsed = parseHeadlessArgs(argv, context.cwd ?? process.cwd());
  if (parsed.kind === 'help') {
    io.stdout(HEADLESS_HELP);
    return 0;
  }
  if (parsed.kind === 'version') {
    io.stdout(`Recon App ${context.version}`);
    return 0;
  }
  if (parsed.kind === 'error') {
    io.stderr(`Error: ${parsed.message}`);
    io.stderr('Run with --headless --help for usage.');
    return EXIT_USAGE;
  }

  try {
    return await executeHeadlessScan(parsed.options, io);
  } catch (error: unknown) {
    const message = truncate(error instanceof Error ? error.message : String(error), 1000);
    io.stderr(`Headless scan failed unexpectedly: ${message}`);
    if (parsed.options.json) {
      io.stdout(JSON.stringify({
        status: 'ERROR',
        target: displayTarget(parsed.options.target),
        error: message,
        exitCode: EXIT_INTERNAL
      }));
    }
    return EXIT_INTERNAL;
  }
}

async function executeHeadlessScan(options: HeadlessOptions, io: CliIo): Promise<number> {
  const failBeforeStart = (message: string): number => {
    io.stderr(`Error: ${message}`);
    if (options.json) {
      io.stdout(JSON.stringify({
        status: 'START_FAILED',
        target: displayTarget(options.target),
        error: message,
        exitCode: EXIT_USAGE
      }));
    }
    return EXIT_USAGE;
  };

  let fileConfig: Record<string, unknown> = {};
  if (options.configPath) {
    const loaded = readJsonObjectFile(options.configPath, '--config');
    if (loaded.error || !loaded.value) return failBeforeStart(loaded.error || '--config file could not be read.');
    fileConfig = loaded.value;
  }

  let scope: EngagementScope | undefined = options.scope;
  if (options.scopeFile) {
    const loaded = readJsonObjectFile(options.scopeFile, '--scope-file');
    if (loaded.error || !loaded.value) return failBeforeStart(loaded.error || '--scope-file could not be read.');
    const validated = validateScopeObject(loaded.value, options.target);
    if ('error' in validated) return failBeforeStart(`Invalid scope file: ${validated.error}`);
    scope = validated.scope;
  } else if (!scope && fileConfig.scope !== undefined && fileConfig.scope !== null) {
    const validated = validateScopeObject(fileConfig.scope, options.target);
    if ('error' in validated) return failBeforeStart(`Invalid scope in --config: ${validated.error}`);
    scope = validated.scope;
  }

  let tools: string[] = [...DEFAULT_TOOLS];
  if (options.tools) {
    tools = options.tools;
  } else if (fileConfig.tools !== undefined) {
    const validated = validateToolList(fileConfig.tools);
    if ('error' in validated) return failBeforeStart(`Invalid tools in --config: ${validated.error}`);
    tools = validated.tools;
  }

  const scanConfig: Record<string, unknown> = { ...fileConfig, tools };
  if (scope) {
    scanConfig.scope = scope;
  } else {
    delete scanConfig.scope;
  }

  const [{ scannerService }, { dbService }, { storage }, { auditService }, { reportService }, { notificationService }] = await Promise.all([
    import('../services/scanner'),
    import('../services/database'),
    import('../services/storage'),
    import('../services/audit'),
    import('../services/reportService'),
    import('../services/notifications')
  ]);

  const targetForDisplay = displayTarget(options.target);
  const sender = createHeadlessSender(buildProgressReporter(options, io.stderr));
  const startedAt = Date.now();

  const start = await scannerService.startScan(
    sender as unknown as Parameters<typeof scannerService.startScan>[0],
    options.target,
    scanConfig
  );

  if (!start.success) {
    const message = truncate(start.error || 'The scan could not be started.', 1000);
    recordAudit(auditService, {
      action: 'scan.headless.start',
      category: 'scan',
      target: targetForDisplay,
      outcome: 'FAILURE',
      actor: 'headless-cli',
      details: { reason: message, tools }
    });
    io.stderr(`Scan could not start: ${message}`);
    if (options.json) {
      io.stdout(JSON.stringify({
        status: 'START_FAILED',
        target: targetForDisplay,
        tools,
        error: message,
        exitCode: EXIT_USAGE
      }));
    }
    return EXIT_USAGE;
  }

  const scanId = start.scanId;
  if (!scanId) {
    const message = 'The scanner reported success without a scan id.';
    io.stderr(message);
    if (options.json) {
      io.stdout(JSON.stringify({
        status: 'ERROR',
        target: targetForDisplay,
        error: message,
        exitCode: EXIT_INTERNAL
      }));
    }
    return EXIT_INTERNAL;
  }

  if (!options.quiet) {
    io.stderr(`Started ${tools.join(', ')} scan ${scanId} against ${targetForDisplay}`);
    io.stderr(`Timeout: ${options.timeoutSeconds}s. Press Ctrl+C to stop.`);
  }

  recordAudit(auditService, {
    action: 'scan.headless.start',
    category: 'scan',
    target: targetForDisplay,
    outcome: 'SUCCESS',
    actor: 'headless-cli',
    details: { scanId, tools, format: options.format, timeoutSeconds: options.timeoutSeconds }
  });

  const controller = new AbortController();
  const onInterrupt = () => controller.abort();
  process.once('SIGINT', onInterrupt);
  process.once('SIGTERM', onInterrupt);

  try {
    const waited = await waitForScanTerminal({
      scanId,
      timeoutMs: options.timeoutSeconds * 1000,
      subscribe: listener => scannerService.onScanFinished(listener),
      readStatus: id => {
        const scan = dbService.getScanById(id);
        return scan ? String(scan.status || '') || null : null;
      },
      requestStop: async reason => {
        const stopped = await scannerService.stopScan(scanId);
        if (stopped.success) return;
        // The scan may have finished between the timeout firing and stopScan.
        // Never overwrite a genuine terminal outcome with STOPPED.
        const current = dbService.getScanById(scanId);
        if (current && isTerminalScanStatus(String(current.status || ''))) return;
        dbService.stopNonTerminalEngines(scanId, reason, new Date().toISOString());
        await storage.updateStatus(scanId, null, 'STOPPED', { reason });
      },
      signal: controller.signal,
      onNotice: message => io.stderr(message)
    });

    let currentScan = dbService.getScanById(scanId);
    let finalStatus = String(currentScan?.status || waited.status || 'UNKNOWN');

    if (!isTerminalScanStatus(finalStatus)) {
      const reason = waited.timedOut
        ? 'Headless scan exceeded the configured timeout.'
        : waited.interrupted
          ? 'Headless scan interrupted by the operator.'
          : 'Headless scan ended without a terminal engine state.';
      dbService.stopNonTerminalEngines(scanId, reason, new Date().toISOString());
      await storage.updateStatus(scanId, null, 'STOPPED', { reason });
      currentScan = dbService.getScanById(scanId);
      finalStatus = String(currentScan?.status || 'STOPPED');
    }

    const durationMs = Date.now() - startedAt;

    let reportPath: string | null = null;
    let reportError: string | null = null;
    let metrics: {
      total: number;
      critical: number;
      high: number;
      medium: number;
      low: number;
      info: number;
      coverageStatus: 'FULL' | 'PARTIAL' | 'NONE';
      coverageLimitation: string;
    } = {
      total: 0, critical: 0, high: 0, medium: 0, low: 0, info: 0,
      coverageStatus: 'NONE',
      coverageLimitation: 'Report metrics could not be compiled.'
    };
    let toolStatuses: Record<string, string> | undefined;

    try {
      const data = await reportService.compileReportData(scanId);
      const stats = reportService.calculateStats(data.findings, data.status, data.toolsUsed, data.toolStatuses);
      toolStatuses = data.toolStatuses;
      metrics = {
        total: stats.total,
        critical: stats.critical,
        high: stats.high,
        medium: stats.medium,
        low: stats.low,
        info: stats.info,
        coverageStatus: stats.coverageStatus,
        coverageLimitation: stats.coverageLimitation
      };

      try {
        reportPath = await generateReport(reportService, options.format, scanId);
        if (options.output) reportPath = copyReportToOutput(reportPath, options.output);
      } catch (error: unknown) {
        reportError = truncate(error instanceof Error ? error.message : String(error), 1000);
      }
    } catch (error: unknown) {
      reportError = `Report data could not be compiled: ${truncate(error instanceof Error ? error.message : String(error), 800)}`;
    }

    try {
      await notificationService.handleScanFinished({ scanId, target: options.target, status: finalStatus });
    } catch {
      // Notification payloads are best-effort; the application log records delivery failures.
    }

    const exitCode = exitCodeForScanResult({
      status: finalStatus,
      timedOut: waited.timedOut,
      interrupted: waited.interrupted,
      reportFailed: Boolean(reportError)
    });

    recordAudit(auditService, {
      action: 'scan.headless.finish',
      category: 'scan',
      target: targetForDisplay,
      outcome: exitCode === EXIT_COMPLETED ? 'SUCCESS' : 'FAILURE',
      actor: 'headless-cli',
      details: {
        scanId,
        status: finalStatus,
        findings: metrics.total,
        reportFormat: options.format,
        reportGenerated: Boolean(reportPath) && !reportError,
        timedOut: waited.timedOut,
        interrupted: waited.interrupted,
        durationMs
      }
    });

    if (options.json) {
      io.stdout(JSON.stringify({
        status: finalStatus,
        scanId,
        target: targetForDisplay,
        tools,
        durationMs,
        timedOut: waited.timedOut,
        interrupted: waited.interrupted,
        findings: {
          total: metrics.total,
          critical: metrics.critical,
          high: metrics.high,
          medium: metrics.medium,
          low: metrics.low,
          info: metrics.info
        },
        coverage: {
          status: metrics.coverageStatus,
          limitation: metrics.coverageLimitation,
          engines: toolStatuses ?? {}
        },
        report: {
          format: options.format,
          path: reportPath,
          ...(reportError ? { error: reportError } : {})
        },
        exitCode
      }));
    } else {
      io.stdout(`Scan ${finalStatus}: ${targetForDisplay}`);
      io.stdout(`Scan ID: ${scanId}`);
      io.stdout(`Duration: ${formatDuration(durationMs)}`);
      io.stdout(`Findings: ${metrics.total} total (critical ${metrics.critical}, high ${metrics.high}, medium ${metrics.medium}, low ${metrics.low}, info ${metrics.info})`);
      io.stdout(`Coverage: ${metrics.coverageStatus}${metrics.coverageStatus === 'FULL' ? '' : ` - ${metrics.coverageLimitation}`}`);
      const engineSummary = summarizeEngineStatuses(toolStatuses);
      if (engineSummary) io.stdout(`Engines: ${engineSummary}`);
      if (reportPath) io.stdout(`Report: ${reportPath}`);
      if (reportError) io.stdout(`Report failed: ${reportError}`);
      if (waited.timedOut) io.stdout(`Timed out after ${options.timeoutSeconds}s; the scan was stopped.`);
      if (waited.interrupted) io.stdout('Interrupted by the operator; the scan was stopped.');
    }

    return exitCode;
  } finally {
    process.removeListener('SIGINT', onInterrupt);
    process.removeListener('SIGTERM', onInterrupt);
    try {
      scannerService.killAll();
    } catch {
      // Scan processes are already gone when cleanup fails.
    }
  }
}

export { EXIT_INCOMPLETE, EXIT_INTERNAL, EXIT_INTERRUPTED, EXIT_TIMEOUT, EXIT_USAGE };
