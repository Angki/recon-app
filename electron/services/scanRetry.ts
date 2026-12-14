export interface RetryScanRecord {
  scanId: string;
  target: string;
  status: string;
  config: Record<string, unknown>;
  engineStatuses?: Record<string, { status: string } | undefined>;
}

export interface RetryPlan {
  sourceScanId: string;
  targetUrl: string;
  tools: string[];
  config: Record<string, unknown>;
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

/** Only a fully completed engine counts as complete coverage. */
function needsRetry(status: string | undefined): boolean {
  return status !== 'COMPLETED';
}

function requestedTools(scan: RetryScanRecord): string[] {
  const fromConfig = Array.isArray(scan.config.tools)
    ? scan.config.tools.filter((tool): tool is string => typeof tool === 'string' && tool.trim() !== '')
    : [];
  const candidates = fromConfig.length > 0 ? fromConfig : Object.keys(scan.engineStatuses || {});
  return [...new Set(candidates)];
}

export function buildRetryPlan(scan: RetryScanRecord): RetryPlan {
  if (!TERMINAL_SCAN_STATUSES.has(scan.status)) {
    throw new Error('Wait for the scan to finish before retrying incomplete engines.');
  }

  const tools = requestedTools(scan);
  if (tools.length === 0) {
    throw new Error('This scan did not record which engines were requested, so it cannot be retried selectively.');
  }

  const incomplete = tools.filter(tool => needsRetry(scan.engineStatuses?.[tool]?.status));
  if (incomplete.length === 0) {
    throw new Error('All requested engines completed with full coverage; there is nothing to retry.');
  }

  return {
    sourceScanId: scan.scanId,
    targetUrl: scan.target,
    tools: incomplete,
    config: {
      ...scan.config,
      tools: incomplete,
      retryOf: scan.scanId,
      retriedEngines: incomplete
    }
  };
}

export function describeRetryEngines(scan: RetryScanRecord): Array<{ tool: string; status: string }> {
  return requestedTools(scan).map(tool => ({
    tool,
    status: scan.engineStatuses?.[tool]?.status || 'NOT_RUN'
  }));
}
