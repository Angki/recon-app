import type { Vulnerability } from './vulnerability';

export interface ToolHealthInfo {
  name: string;
  displayName: string;
  category: 'recon' | 'dast' | 'fuzz' | 'network' | 'tls' | 'secrets' | 'sast' | 'sca';
  installed: boolean;
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  resolvedPath: string;
  requiresManual?: boolean;
}

export type AuthProfileType = 'bearer' | 'basic' | 'apiKey' | 'cookie' | 'custom';

export interface AuthProfilePublic {
  id: string;
  name: string;
  type: AuthProfileType;
  headerName?: string;
  expiresAt?: string;
  sessionHealthCheck?: { endpointUrl: string; expectedStatus?: number; timeoutMs?: number };
  createdAt: string;
  updatedAt: string;
  hasSecret: boolean;
  maskedToken: string;
}

export interface AuthProfileInput {
  name: string;
  type: AuthProfileType;
  rawSecret: string;
  headerName?: string;
  expiresAt?: string;
  sessionHealthCheck?: { endpointUrl: string; expectedStatus?: number; timeoutMs?: number };
}

export interface AuthValidationResult {
  valid: boolean;
  profileName: string;
}

export interface AuditEventPublic {
  id: number;
  timestamp: string;
  category: string;
  action: string;
  actor: string;
  target?: string;
  outcome: 'SUCCESS' | 'FAILURE' | 'DENIED';
  details: Record<string, unknown> | null;
}

export interface AuditListResponse {
  events: AuditEventPublic[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export type QueueItemStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'DEGRADED'
  | 'PARTIAL'
  | 'FAILED'
  | 'STOPPED'
  | 'CANCELLED';

export interface ScanQueueItemPublic {
  id: string;
  label: string;
  targetUrl: string;
  status: QueueItemStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  scanId?: string;
  error?: string;
  scheduleId?: string;
  tools: string[];
}

export interface ScanSchedulePublic {
  id: string;
  label: string;
  targetUrl: string;
  intervalMinutes: number;
  enabled: boolean;
  nextRunAt: string;
  lastRunAt?: string;
  createdAt: string;
  updatedAt: string;
  tools: string[];
}

export interface ScanQueueSnapshot {
  items: ScanQueueItemPublic[];
  schedules: ScanSchedulePublic[];
  runningItemId: string | null;
}

export interface RiskSeverityCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
  info: number;
  total: number;
}

export interface RiskExploitMetrics {
  uniqueCves: number;
  enrichedCves: number;
  scoredCves: number;
  kevCves: number;
  kevFindings: number;
  highEpssFindings: number;
  kevDueSoonFindings: number;
  maxEpss: number | null;
  avgEpss: number | null;
}

export interface RiskTrendPoint {
  scanId: string;
  target: string;
  status: string;
  startTime: string;
  endTime: string | null;
  coverage: 'FULL' | 'PARTIAL' | 'NONE';
  counts: RiskSeverityCounts;
  riskScore: number;
  exploit: RiskExploitMetrics;
}

export interface RiskCveRow {
  cveId: string;
  count: number;
  severity: string;
  sampleFinding: string;
  scanner: string;
  epssScore: number | null;
  epssPercentile: number | null;
  kev: boolean;
  kevDueDate: string | null;
  kevName: string | null;
  kevRansomware: boolean | null;
}

export interface RiskEnrichmentStatus {
  cachedCves: number;
  kevCves: number;
  epssFetchedAt: string | null;
  kevFetchedAt: string | null;
  kevCatalogVersion: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  stale: boolean;
  staleAfterHours: number;
}

export interface RiskTrendResult {
  target: string | null;
  targets: string[];
  points: RiskTrendPoint[];
  latestCves: RiskCveRow[];
  enrichment: {
    status: RiskEnrichmentStatus;
    requestedCves: number;
    missingCves: number;
    highEpssThreshold: number;
  };
  generatedAt: string;
}

export interface RiskEnrichmentRefreshResult {
  success: boolean;
  requested: number;
  updated: number;
  epssCount: number;
  kevCount: number;
  error?: string;
  warnings: string[];
  status: RiskEnrichmentStatus;
}

export interface ScreenshotEvidenceRecord {
  id: number;
  scanId: string;
  url: string;
  status: 'CAPTURED' | 'FAILED';
  reason: string | null;
  width: number | null;
  height: number | null;
  bytes: number | null;
  capturedAt: string | null;
  exists: boolean;
}

export interface ScreenshotCaptureSummary {
  scanId: string;
  enabled: boolean;
  eligible: number;
  selected: number;
  captured: number;
  failed: number;
  skipped: number;
  reason?: string;
  records: ScreenshotEvidenceRecord[];
}

export interface WordlistInfo {
  name: string;
  path: string;
  entries: number;
  bytes: number;
  modifiedAt: string;
  active: boolean;
  builtin: boolean;
  usable: boolean;
  problem?: string;
}

export interface WordlistListResult {
  directory: string;
  activePath: string | null;
  wordlists: WordlistInfo[];
}

export type SignatureStatus = 'SIGNED' | 'UNSIGNED' | 'UNKNOWN' | 'NOT_APPLICABLE';

export interface AppBuildInfo {
  version: string;
  packaged: boolean;
  platform: string;
  arch: string;
  signature: {
    status: SignatureStatus;
    detail: string;
    signer?: string;
  };
  updateFeed: {
    configured: boolean;
    displayUrl: string | null;
  };
  updatePolicy: {
    automaticDownload: false;
    automaticInstall: false;
    description: string;
  };
  checkedAt: string;
}

export type UpdateCheckStatus = 'NOT_CONFIGURED' | 'UP_TO_DATE' | 'UPDATE_AVAILABLE' | 'FEED_UNAVAILABLE';

export interface UpdateCheckResult {
  status: UpdateCheckStatus;
  currentVersion: string;
  latestVersion?: string;
  downloadUrl?: string;
  sha512?: string;
  size?: number;
  releaseDate?: string;
  feedUrl?: string;
  checkedAt: string;
  error?: string;
}

export {};

declare global {
  interface Window {
    api: {
      getEndpoints: (scanId: string, options?: {page?:number;search?:string}) => Promise<{items:import('./workflow').EndpointRecord[];total:number;page:number}>;
      prepareTestingWorkflow: (reference: import('./workflow').WorkflowRef, tool?: string) => Promise<import('./workflow').TestingDraft>;
      getWorkflowRuns: (scanId: string) => Promise<import('./workflow').WorkflowRun[]>;
      startScan: (targetUrl: string, config: Record<string, unknown>) => Promise<{success?: boolean; scanId?: string; error?: string}>;
      stopScan: (scanId: string) => Promise<{success?: boolean}>;
      getScanRetryPlan: (scanId: string) => Promise<{ sourceScanId: string; targetUrl: string; engines: Array<{ tool: string; status: string }> }>;
      retryScan: (scanId: string) => Promise<{success?: boolean; scanId?: string; error?: string}>;
      onScanOutput: (callback: (event: unknown, data: { scanId: string, scanner: string, type: 'stdout' | 'stderr', message: string }) => void) => () => void;
      onScanStatus: (callback: (event: unknown, data: { scanId: string, status: string, scanner: string, reason?: string, code?: number | null, resultCount?: number }) => void) => () => void;
      onScanFindings: (callback: (event: unknown, data: { scanId: string, scanner: string, findings: Vulnerability[] }) => void) => () => void;
      onScanStats: (callback: (event: unknown, data: { scanId: string, stats: any }) => void) => () => void;
      onScanEndpointsDiscovered: (callback: (event: unknown, data: { scanId: string, scanner: string, count: number, endpoints: import('./workflow').EndpointRecord[], jwtTokens?: string[] }) => void) => () => void;
      getHistory: () => Promise<any>;
      getHistoryPage: (options?: { page?: number; limit?: number; search?: string; status?: string }) => Promise<{ scans: any[]; total: number; page: number; limit: number; totalPages: number }>;
      getScan: (scanId: string) => Promise<any>;
      getBaselineCandidates: (scanId: string) => Promise<Array<{ scanId: string; target: string; status: string; startTime: string }>>;
      getFindingsPaginated: (scanId: string, options: { page?: number, limit?: number, severity?: string, scanner?: string, search?: string }) => Promise<{ findings: Vulnerability[], total: number, page: number, limit: number }>;
      importFindings: (input: { scanId: string; format: 'json' | 'csv'; content: string; sourceName?: string }) => Promise<{ total: number; inserted: number; duplicates: number; observations: number; skipped: number; warnings: string[] }>;
      setTriageDecision: (input: import('./triage').TriageInput) => Promise<import('./triage').TriageDecision>;
      getTriageDecisions: (scanId?: string) => Promise<import('./triage').TriageDecision[]>;
      compareBaseline: (currentScanId: string, baselineScanId: string) => Promise<import('./triage').BaselineComparison>;
      openReportFolder: (scanId: string) => Promise<unknown>;
      deleteScan: (scanId: string) => Promise<boolean>;
      clearAllScans: () => Promise<boolean>;
      exportReport: (scanId: string, format: 'html' | 'md' | 'json' | 'sarif' | 'pdf' | 'csv') => Promise<{ success: boolean; filePath: string }>;
      getReportStats: (scanId: string) => Promise<any>;
      getSettings: () => Promise<any>;
      saveSettings: (settings: any) => Promise<any>;
      testWebhook: () => Promise<{ success: boolean; statusCode?: number; error?: string }>;

      // Risk trend & exploit intelligence
      getRiskTargets: () => Promise<string[]>;
      getRiskTrend: (options?: { target?: string; limit?: number }) => Promise<RiskTrendResult>;
      refreshRiskEnrichment: (target?: string) => Promise<RiskEnrichmentRefreshResult>;

      // Screenshot evidence
      getScreenshots: (scanId: string) => Promise<ScreenshotEvidenceRecord[]>;
      getScreenshotData: (scanId: string, screenshotId: number) => Promise<{ dataUrl: string; record: ScreenshotEvidenceRecord }>;
      captureScreenshots: (scanId: string) => Promise<ScreenshotCaptureSummary>;
      onScanScreenshots: (callback: (event: unknown, data: { scanId: string; summary: ScreenshotCaptureSummary }) => void) => () => void;

      // Managed wordlists
      getWordlists: () => Promise<WordlistListResult>;
      importWordlist: () => Promise<{ canceled: true } | ({ canceled: false; imported: WordlistInfo } & WordlistListResult)>;
      setActiveWordlist: (name: string | null) => Promise<WordlistListResult>;
      deleteWordlist: (name: string) => Promise<WordlistListResult>;
      openWordlistsFolder: () => Promise<string>;

      analyzeLogs: (logs: string, prompt: string) => Promise<string>;
      getOllamaModels: (customBaseUrl?: string) => Promise<{ success: boolean; models: string[]; error?: string }>;
      testAiConnection: (provider?: string, customBaseUrl?: string) => Promise<{ success: boolean; latencyMs: number; message: string; modelCount?: number }>;
      analyzeScan: (scanId: string, preset: string, customPrompt?: string) => Promise<string>;
      chatCopilot: (scanId: string, history: Array<{ role: 'user' | 'assistant'; content: string }>, message: string) => Promise<string>;
      getAiAnalyses: (scanId: string) => Promise<Array<Record<string, unknown>>>;
      getLatestAiAnalysis: (scanId: string, preset?: string) => Promise<Record<string, unknown> | null>;
      onAiProgress: (callback: (event: unknown, msg: string) => void) => () => void;

      
      // Tool Manager & Health Matrix
      getToolsHealth: () => Promise<ToolHealthInfo[]>;
      updateTool: (toolName: string) => Promise<boolean>;
      updateAllTools: () => Promise<void>;
      preflightSmoke: (toolId: string) => Promise<{ passed: boolean; status: string; version?: string; durationMs: number; details: string; error?: string }>;
      rollbackTool: (toolName: string) => Promise<boolean>;
      uninstallTool: (toolName: string) => Promise<boolean>;
      isToolLocked: (toolName: string) => Promise<{ locked: boolean; activeScanId?: string }>;
      onToolUpdateProgress: (callback: (event: unknown, data: { tool: string, message: string }) => void) => () => void;
      onToolUpdateStatus: (callback: (event: unknown, status: string) => void) => () => void;

      // Scan Queue & Recurring Monitoring
      getScanQueue: () => Promise<ScanQueueSnapshot>;
      enqueueScan: (targetUrl: string, config: Record<string, unknown>, label?: string) => Promise<ScanQueueItemPublic>;
      cancelQueueItem: (itemId: string) => Promise<{ success: boolean; error?: string }>;
      clearQueueFinished: () => Promise<{ removed: number }>;
      createScanSchedule: (input: { label: string; targetUrl: string; config: Record<string, unknown>; intervalMinutes: number }) => Promise<ScanSchedulePublic>;
      updateScanSchedule: (scheduleId: string, patch: { enabled?: boolean; intervalMinutes?: number; label?: string }) => Promise<ScanSchedulePublic>;
      deleteScanSchedule: (scheduleId: string) => Promise<{ removed: boolean }>;
      runScanScheduleNow: (scheduleId: string) => Promise<ScanQueueItemPublic>;
      onScanQueueUpdate: (callback: (event: unknown, snapshot: ScanQueueSnapshot) => void) => () => void;

      // Legacy updater
      updateTools: () => Promise<void>;
      onUpdateOutput: (callback: (event: unknown, msg: string) => void) => () => void;
      onUpdateStatus: (callback: (event: unknown, status: string) => void) => () => void;
      checkDependencies: () => Promise<any[]>;
      installDependencies: () => Promise<void>;
      onInstallProgress: (callback: (event: unknown, msg: string) => void) => () => void;
      openExternal: (url: string) => Promise<void>;

      // System Diagnostics & Operational Logging
      getDiagnostics: () => Promise<Record<string, unknown>>;
      getRecentLogs: (maxLines?: number) => Promise<string[]>;

      // Database Backup & Retention
      createBackup: () => Promise<{ backupPath: string; timestamp: string; sizeBytes: number }>;
      listBackups: () => Promise<{ filename: string; path: string; sizeBytes: number; createdAt: string }[]>;
      enforceRetention: (maxDays?: number, maxTotalBytes?: number) => Promise<{ deletedFiles: number; reclaimedBytes: number }>;
      restoreBackup: (filename: string) => Promise<{ restoredPath: string; safetyBackupPath: string; scanCount: number; findingCount: number }>;
      getStorageUsage: () => Promise<{ totalBytes: number; scans: Array<{ scanId: string; bytes: number; lastModified: string }> }>;
      enforceArtifactRetention: () => Promise<{ scansScanned: number; scansPruned: number; removedFiles: number; freedBytes: number; totalBytes: number; overBudget: boolean }>;

      // Audit trail
      getAuditEvents: (options?: { page?: number; limit?: number; category?: string; action?: string }) => Promise<AuditListResponse>;
      getAuditCategories: () => Promise<string[]>;

      // Request Workspace & Dataflow
      importRawHttp: (rawText: string, defaultHost?: string) => Promise<any>;
      importHar: (harContent: string) => Promise<any[]>;
      importOpenApi: (specContent: string, defaultBaseUrl?: string) => Promise<any[]>;
      inspectParameters: (req: any) => Promise<any>;
      buildToolPreview: (tool: string, req: any, authHeader?: string) => Promise<string[]>;

      // Auth Profiles & Vault
      getAuthProfiles: () => Promise<AuthProfilePublic[]>;
      createAuthProfile: (params: AuthProfileInput) => Promise<AuthProfilePublic>;
      deleteAuthProfile: (profileId: string) => Promise<boolean>;
      validateAuthSession: (profileId: string) => Promise<AuthValidationResult>;

      // Engagement Scope
      evaluateScopeUrl: (url: string, scope: any) => Promise<{ inScope: boolean; reason?: string }>;

      // Docker Management
      getDockerStatus: () => Promise<{ installed: boolean; running: boolean; version?: string; desktopExecutable?: string }>;
      startDocker: () => Promise<{ ready: boolean; error?: string }>;

      // Application Version & Update Readiness
      getAppVersion: () => Promise<string>;
      getAppBuildInfo: () => Promise<AppBuildInfo>;
      checkAppUpdates: () => Promise<UpdateCheckResult>;
    }
  }
}
