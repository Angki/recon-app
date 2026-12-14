import fs from 'fs';
import Database from 'better-sqlite3';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { logger } from './logger';
import { ScanStateMachine } from './runner/stateMachine';
import { MigrationManager } from './db/migrations';
import { computeFindingFingerprint, normalizeLocation, type FingerprintSource } from './db/fingerprint';
import { BaselineComparator, type BaselineComparisonResult } from './db/baseline';

export interface EngineStatusDetail {
  status: string;
  reason?: string;
  exitCode?: number | null;
  artifactPath?: string;
  resultCount?: number;
  durationMs?: number;
  updatedAt?: string;
}

const INVENTORY_SCANNERS = new Set([
  'subfinder', 'alterx', 'dnsx', 'httpx', 'tlsx', 'naabu', 'katana', 'gau',
  'ffuf', 'arjun', 'whatweb', 'wafw00f', 'nmap', 'cmseek'
]);

const FLAW_SIGNATURES: Array<[RegExp, string]> = [
  [/cross[- ]site scripting|\bxss\b|script injection/i, 'xss'],
  [/sql injection|\bsqli\b|sql-injection/i, 'sqli'],
  [/path traversal|directory traversal|local file inclusion|\blfi\b/i, 'path-traversal'],
  [/remote code execution|command injection|command execution|os command|\brce\b/i, 'rce'],
  [/open redirect|url redirection/i, 'open-redirect'],
  [/cross[- ]site request forgery|\bcsrf\b/i, 'csrf'],
  [/server[- ]side request forgery|\bssrf\b/i, 'ssrf'],
  [/xml external entit|\bxxe\b/i, 'xxe'],
  [/insecure direct object|\bidor\b/i, 'idor'],
  [/security header|content[- ]security[- ]policy|strict[- ]transport[- ]security|\bhsts\b|x[- ]frame[- ]options|referrer[- ]policy|permissions[- ]policy/i, 'security-headers'],
  [/cookie.*(secure|httponly|samesite)|session cookie/i, 'cookie-flags'],
  [/information disclosure|version disclosure|server banner/i, 'info-disclosure'],
];

function flawSignature(finding: Record<string, unknown>): string {
  const cve = finding.cveId || finding.cve || finding.cve_id;
  if (cve) return `cve:${String(cve).toLowerCase().trim()}`;
  const id = String(finding.id || '').toLowerCase().trim();
  // Posture checks and advisory correlations have stable, unique IDs; collapsing
  // them through the heuristic signatures would silently drop valid findings.
  if (/^(posture|advisory)-/.test(id)) return id;
  const haystack = `${String(finding.id || '')} ${String(finding.name || '')}`;
  for (const [pattern, signature] of FLAW_SIGNATURES) {
    if (pattern.test(haystack)) return signature;
  }
  return haystack.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function isInventoryFinding(scanner: string, finding: Record<string, unknown>): boolean {
  const severity = String(finding.severity || 'info').toLowerCase();
  if (severity !== 'info') return false;
  const id = String(finding.id || '').toLowerCase();
  if (id.includes('open-ports') || id.includes('directory') || id.includes('endpoint') || id.includes('tech')) return true;
  return INVENTORY_SCANNERS.has(scanner.toLowerCase());
}

function normalizeEvidence(value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function buildFingerprintSource(scanner: string, finding: Record<string, unknown>): FingerprintSource {
  return {
    scanner,
    type: String(finding.id || finding.type || 'unknown'),
    name: String(finding.name || 'Unknown Finding'),
    url: String(finding.url || ''),
    param: finding.param ? String(finding.param) : finding.parameter ? String(finding.parameter) : undefined,
    filePath: finding.filePath ? String(finding.filePath) : finding.file ? String(finding.file) : undefined,
    lineNumber: finding.lineNumber !== undefined ? Number(finding.lineNumber) : finding.line !== undefined ? Number(finding.line) : undefined,
    ruleId: finding.ruleId ? String(finding.ruleId) : finding.rule ? String(finding.rule) : undefined,
    packageName: finding.packageName ? String(finding.packageName) : finding.package ? String(finding.package) : undefined,
    packageVersion: finding.packageVersion ? String(finding.packageVersion) : finding.version ? String(finding.version) : undefined,
    cveId: finding.cveId ? String(finding.cveId) : undefined
  };
}

export interface RestoreResult {
  restoredPath: string;
  safetyBackupPath: string;
  scanCount: number;
  findingCount: number;
}

export class DatabaseService {
  private db: Database.Database;
  private readonly baseDir: string;
  private readonly dbPath: string;
  private restoring = false;

  constructor() {
    this.baseDir = path.join(os.homedir(), 'Documents', 'SecOpsScans');
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
    }
    this.dbPath = path.join(this.baseDir, 'recon_app.sqlite');
    this.db = this.openConnection();
    this.initSchema();
  }

  private openConnection(): Database.Database {
    return new Database(this.dbPath, {
      verbose: process.env.NODE_ENV === 'development' ? (message?: unknown, ...args: unknown[]) => logger.debug(message, ...args) : undefined
    });
  }

  private removeWalSidecars() {
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${this.dbPath}${suffix}`;
      if (fs.existsSync(sidecar)) {
        fs.rmSync(sidecar, { force: true });
      }
    }
  }

  async restoreFromBackup(backupPath: string): Promise<RestoreResult> {
    if (this.restoring) {
      throw new Error('A database restore is already in progress.');
    }
    const activeScans = this.getDanglingScans();
    if (activeScans.length > 0) {
      throw new Error(
        `Cannot restore while ${activeScans.length} scan(s) are active. Stop them first: ` +
        activeScans.map(scan => scan.scanId).join(', ')
      );
    }

    const resolvedBackup = path.resolve(backupPath);
    if (resolvedBackup === path.resolve(this.dbPath)) {
      throw new Error('Refusing to restore the live database file onto itself.');
    }
    if (!fs.existsSync(resolvedBackup)) {
      throw new Error(`Backup file not found: ${resolvedBackup}`);
    }

    this.restoring = true;
    const { BackupManager } = await import('./db/backup');
    const backupManager = new BackupManager(this.baseDir);
    try {
      const validation = backupManager.validateBackupFile(resolvedBackup);
      if (!validation.valid) {
        throw new Error(`Backup validation failed: ${validation.reason}`);
      }

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const safety = await backupManager.createBackup(this.db, `pre_restore_safety_${timestamp}.sqlite`);

      try {
        this.db.pragma('wal_checkpoint(TRUNCATE)');
      } catch (err: unknown) {
        logger.warn(`WAL checkpoint before restore failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      this.db.close();
      this.removeWalSidecars();
      fs.copyFileSync(resolvedBackup, this.dbPath);

      try {
        this.db = this.openConnection();
        this.initSchema();
      } catch (err: unknown) {
        logger.error(`Restored database could not be opened; rolling back to safety backup: ${err instanceof Error ? err.message : String(err)}`);
        try {
          this.removeWalSidecars();
          fs.copyFileSync(safety.backupPath, this.dbPath);
          this.db = this.openConnection();
          this.initSchema();
        } catch (rollbackErr: unknown) {
          logger.error(`Rollback to safety backup failed: ${rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)}`);
        }
        throw new Error(`Restore aborted because the backup database could not be opened: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
      }

      const scanCount = Number((this.db.prepare('SELECT COUNT(*) AS total FROM scans').get() as { total: number }).total);
      const findingCount = Number((this.db.prepare('SELECT COUNT(*) AS total FROM findings').get() as { total: number }).total);
      logger.info(`Database restored from ${resolvedBackup} (safety copy: ${safety.backupPath})`);

      return {
        restoredPath: this.dbPath,
        safetyBackupPath: safety.backupPath,
        scanCount,
        findingCount
      };
    } finally {
      this.restoring = false;
    }
  }

  private initSchema() {
    this.db.pragma('journal_mode = WAL');
    MigrationManager.runMigrations(this.db);
    this.initWorkspaceSchema();
    this.activateIncrementalAutoVacuum();
    if (process.env.RECON_SKIP_DANGLING_RECOVERY === '1') {
      // Another application instance may still own these non-terminal scans.
      // Recovery happens on the next startup that can prove exclusive access.
      logger.warn('Skipping dangling-scan recovery because database ownership is not exclusive.');
      return;
    }
    ScanStateMachine.recoverDanglingScans(this);
    this.reconcileOrphanedEngineStatuses();
  }

  reconcileOrphanedEngineStatuses(): number {
    try {
      const now = new Date().toISOString();
      const reason = 'Interrupted when the application session ended; no active engine process remained.';
      const stmt = this.db.prepare(`
        UPDATE scan_status
        SET status = 'STOPPED', reason = COALESCE(reason, ?), updatedAt = ?
        WHERE status IN ('RUNNING', 'QUEUED', 'VALIDATING', 'PARSING')
          AND scanId IN (
            SELECT scanId FROM scans
            WHERE status NOT IN ('RUNNING', 'VALIDATING', 'PARSING', 'QUEUED')
          )
      `);
      return stmt.run(reason, now).changes;
    } catch {
      return 0;
    }
  }

  private autoVacuumMode(): number {
    return Number(this.db.pragma('auto_vacuum', { simple: true }) || 0);
  }

  private activateIncrementalAutoVacuum() {
    try {
      if (this.autoVacuumMode() === 2) return;
      this.db.pragma('auto_vacuum = INCREMENTAL');
      // VACUUM is required before auto_vacuum takes effect on an existing file.
      this.db.exec('VACUUM');
      logger.info('Database rebuilt with incremental auto_vacuum enabled');
    } catch (err: unknown) {
      logger.warn(`Could not enable incremental auto_vacuum: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private reclaimSpace() {
    try {
      this.db.pragma('optimize');
      if (this.autoVacuumMode() === 2) {
        const freelist = Number(this.db.pragma('freelist_count', { simple: true }) || 0);
        if (freelist > 0) {
          this.db.pragma('incremental_vacuum');
          logger.info(`Reclaimed ${freelist} free page(s) from the database`);
        }
      }
    } catch (err: unknown) {
      logger.warn(`Database space reclamation failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private initWorkspaceSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS engagements (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        targetType TEXT NOT NULL,
        targetCanonical TEXT NOT NULL,
        scopeJson TEXT NOT NULL,
        budgetJson TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS requests_workspace (
        id TEXT PRIMARY KEY,
        engagementId TEXT,
        scanId TEXT,
        name TEXT NOT NULL,
        method TEXT NOT NULL,
        url TEXT NOT NULL,
        queryJson TEXT,
        headersJson TEXT,
        cookiesJson TEXT,
        contentType TEXT,
        body TEXT,
        authProfileId TEXT,
        testParametersJson TEXT,
        provenanceJson TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS auth_profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        authType TEXT NOT NULL,
        secretRef TEXT NOT NULL,
        headerName TEXT,
        expiresAt TEXT,
        sessionHealthJson TEXT,
        csrfConfigJson TEXT,
        refreshConfigJson TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ai_analyses (
        id TEXT PRIMARY KEY,
        scanId TEXT NOT NULL,
        preset TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        analysisText TEXT NOT NULL,
        contextVersion TEXT,
        evidenceIdsJson TEXT,
        createdAt TEXT NOT NULL
      );
    `);
  }

  getRawDatabase(): Database.Database {
    return this.db;
  }

  // Scans
  insertScan(scanId: string, target: string, status: string, startTime: string, config: Record<string, unknown>) {
    const stmt = this.db.prepare('INSERT INTO scans (scanId, target, status, startTime, config) VALUES (?, ?, ?, ?, ?)');
    stmt.run(scanId, target, status, startTime, JSON.stringify(config));
  }

  updateScanStatus(scanId: string, status: string, endTime?: string) {
    if (endTime) {
      const stmt = this.db.prepare('UPDATE scans SET status = ?, endTime = ? WHERE scanId = ?');
      stmt.run(status, endTime, scanId);
    } else {
      const stmt = this.db.prepare('UPDATE scans SET status = ? WHERE scanId = ?');
      stmt.run(status, scanId);
    }
  }

  getDanglingScans(): { scanId: string; status: string }[] {
    const stmt = this.db.prepare("SELECT scanId, status FROM scans WHERE status IN ('RUNNING', 'VALIDATING', 'PARSING', 'QUEUED')");
    return stmt.all() as { scanId: string; status: string }[];
  }

  stopNonTerminalEngines(scanId: string, reason: string, updatedAt: string): number {
    const stmt = this.db.prepare(`
      UPDATE scan_status
      SET status = 'STOPPED', reason = ?, updatedAt = ?
      WHERE scanId = ? AND status IN ('RUNNING', 'QUEUED', 'VALIDATING', 'PARSING')
    `);
    return stmt.run(reason, updatedAt, scanId).changes;
  }

  updateScannerStatus(scanId: string, scanner: string, status: string, details: Partial<Omit<EngineStatusDetail, 'status'>> = {}) {
    const stmt = this.db.prepare(`
      INSERT INTO scan_status (scanId, scanner, status, reason, exitCode, artifactPath, resultCount, durationMs, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(scanId, scanner) DO UPDATE SET
        status = excluded.status,
        reason = COALESCE(excluded.reason, scan_status.reason),
        exitCode = COALESCE(excluded.exitCode, scan_status.exitCode),
        artifactPath = COALESCE(excluded.artifactPath, scan_status.artifactPath),
        resultCount = COALESCE(excluded.resultCount, scan_status.resultCount),
        durationMs = COALESCE(excluded.durationMs, scan_status.durationMs),
        updatedAt = excluded.updatedAt
    `);
    stmt.run(
      scanId,
      scanner,
      status,
      details.reason ?? null,
      details.exitCode === undefined ? null : details.exitCode,
      details.artifactPath ?? null,
      details.resultCount === undefined ? null : details.resultCount,
      details.durationMs === undefined ? null : details.durationMs,
      new Date().toISOString()
    );
  }

  private decodeEngineStatuses(rows: unknown[]): { compat: Record<string, string>; details: Record<string, EngineStatusDetail> } {
    const compat: Record<string, string> = {};
    const details: Record<string, EngineStatusDetail> = {};
    for (const entry of rows) {
      const row = entry as Record<string, unknown>;
      const scanner = String(row.scanner);
      compat[`${scanner}Status`] = String(row.status);
      details[scanner] = {
        status: String(row.status),
        reason: row.reason ? String(row.reason) : undefined,
        exitCode: row.exitCode === null || row.exitCode === undefined ? undefined : Number(row.exitCode),
        artifactPath: row.artifactPath ? String(row.artifactPath) : undefined,
        resultCount: row.resultCount === null || row.resultCount === undefined ? undefined : Number(row.resultCount),
        durationMs: row.durationMs === null || row.durationMs === undefined ? undefined : Number(row.durationMs),
        updatedAt: row.updatedAt ? String(row.updatedAt) : undefined
      };
    }
    return { compat, details };
  }

  private mapHistoryScan(scanRaw: unknown, statusRows: unknown[]) {
    const scan = scanRaw as Record<string, unknown>;
    let parsedConfig: Record<string, unknown>;
    try {
      parsedConfig = JSON.parse((scan.config as string) || '{}');
    } catch {
      parsedConfig = {};
    }
    const { compat, details } = this.decodeEngineStatuses(statusRows);

    return {
      scanId: scan.scanId,
      target: scan.target,
      status: scan.status,
      startTime: scan.startTime,
      endTime: scan.endTime,
      config: parsedConfig,
      engineStatuses: details,
      ...compat
    };
  }

  getHistory() {
    const scans = this.db.prepare('SELECT * FROM scans ORDER BY startTime DESC').all();
    const scanStatuses = this.db.prepare('SELECT * FROM scan_status').all();

    // Map statuses back to scan metadata shape for backward compatibility
    return scans.map((scanRaw: unknown) => {
      const scan = scanRaw as Record<string, unknown>;
      const statuses = scanStatuses.filter((sRaw: unknown) => (sRaw as Record<string, unknown>).scanId === scan.scanId);
      return this.mapHistoryScan(scan, statuses);
    });
  }

  getHistoryPage(options: { page?: number; limit?: number; search?: string; status?: string } = {}) {
    const page = Math.max(1, Math.floor(options.page ?? 1));
    const limit = Math.min(200, Math.max(1, Math.floor(options.limit ?? 25)));
    const search = String(options.search || '').trim().toLowerCase();
    const status = String(options.status || '').trim().toUpperCase();

    const clauses: string[] = [];
    const params: string[] = [];
    if (search) {
      clauses.push('(instr(lower(target), ?) > 0 OR instr(lower(scanId), ?) > 0)');
      params.push(search, search);
    }
    if (status) {
      clauses.push('status = ?');
      params.push(status);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

    const countRow = this.db.prepare(`SELECT COUNT(*) AS total FROM scans ${where}`).get(...params) as { total: number };
    const total = Number(countRow?.total || 0);
    const scans = this.db.prepare(
      `SELECT * FROM scans ${where} ORDER BY startTime DESC LIMIT ? OFFSET ?`
    ).all(...params, limit, (page - 1) * limit) as Array<Record<string, unknown>>;

    const statusesByScan = new Map<string, unknown[]>();
    if (scans.length > 0) {
      const ids = scans.map(scan => String(scan.scanId));
      const placeholders = ids.map(() => '?').join(',');
      const statusRows = this.db.prepare(`SELECT * FROM scan_status WHERE scanId IN (${placeholders})`).all(...ids) as Array<Record<string, unknown>>;
      for (const row of statusRows) {
        const key = String(row.scanId);
        const existing = statusesByScan.get(key);
        if (existing) existing.push(row);
        else statusesByScan.set(key, [row]);
      }
    }

    return {
      scans: scans.map(scan => this.mapHistoryScan(scan, statusesByScan.get(String(scan.scanId)) || [])),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit))
    };
  }

  getBaselineCandidates(scanId: string) {
    const current = this.db.prepare('SELECT target FROM scans WHERE scanId = ?').get(scanId) as { target?: string } | undefined;
    if (!current?.target) return [];

    const normalize = (raw: string) => {
      const value = String(raw || '').trim();
      if (!value) return '';
      try {
        const url = new URL(value);
        const pathname = url.pathname.replace(/\/+$/, '') || '/';
        return `${url.protocol}//${url.host.toLowerCase()}${pathname}`;
      } catch {
        return value.toLowerCase().replace(/\/+$/, '');
      }
    };

    const target = normalize(current.target);
    const rows = this.db.prepare(
      "SELECT scanId, target, status, startTime FROM scans WHERE status = 'COMPLETED' AND scanId != ? ORDER BY startTime DESC"
    ).all(scanId) as Array<{ scanId: string; target: string; status: string; startTime: string }>;

    return rows.filter(row => normalize(row.target) === target);
  }

  deleteScan(scanId: string) {
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM findings WHERE scanId = ?').run(scanId);
      this.db.prepare('DELETE FROM observations WHERE scanId = ?').run(scanId);
      this.db.prepare('DELETE FROM endpoints WHERE scanId = ?').run(scanId);
      this.db.prepare('DELETE FROM scan_screenshots WHERE scanId = ?').run(scanId);
      this.db.prepare('DELETE FROM scan_status WHERE scanId = ?').run(scanId);
      this.db.prepare('DELETE FROM ai_analyses WHERE scanId = ?').run(scanId);
      this.db.prepare('DELETE FROM scans WHERE scanId = ?').run(scanId);
    });
    tx();
    this.reclaimSpace();
  }

  clearAllScans() {
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM findings').run();
      this.db.prepare('DELETE FROM observations').run();
      this.db.prepare('DELETE FROM endpoints').run();
      this.db.prepare('DELETE FROM scan_screenshots').run();
      this.db.prepare('DELETE FROM scan_status').run();
      this.db.prepare('DELETE FROM ai_analyses').run();
      this.db.prepare('DELETE FROM scans').run();
    });
    tx();
    this.reclaimSpace();
  }

  getScanById(scanId: string) {
    const scan = this.db.prepare('SELECT * FROM scans WHERE scanId = ?').get(scanId);
    if (!scan) return null;
    const scanStatuses = this.db.prepare('SELECT * FROM scan_status WHERE scanId = ?').all(scanId);
    const scanRecord = scan as Record<string, unknown>;
    const parsedConfig = JSON.parse((scanRecord.config as string) || '{}');
    const { compat, details } = this.decodeEngineStatuses(scanStatuses);

    return {
      scanId: scanRecord.scanId,
      target: scanRecord.target,
      status: scanRecord.status,
      startTime: scanRecord.startTime,
      endTime: scanRecord.endTime,
      config: parsedConfig,
      engineStatuses: details,
      ...compat
    };
  }

  // Findings
  insertFinding(scanId: string, scanner: string, finding: Record<string, unknown>) {
    this.insertFindings(scanId, scanner, [finding]);
  }

  insertFindings(
    scanId: string,
    scanner: string,
    findings: Record<string, unknown>[]
  ): { insertedFindings: Record<string, unknown>[]; observationCount: number; duplicateCount: number } {
    const stmt = this.db.prepare(`
      INSERT INTO findings (scanId, scanner, type, name, severity, url, description, rawJson, fingerprint, canonicalKey, evidenceJson)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const existingKeys = new Set<string>(
      (this.db.prepare('SELECT canonicalKey FROM findings WHERE scanId = ? AND canonicalKey IS NOT NULL').all(scanId) as { canonicalKey: string }[])
        .map(row => row.canonicalKey)
    );

    const insertedFindings: Record<string, unknown>[] = [];
    let observationCount = 0;
    let duplicateCount = 0;

    const insertMany = this.db.transaction((items: Record<string, unknown>[]) => {
      for (const finding of items) {
        const severity = String(finding.severity || 'info').toLowerCase();

        if (isInventoryFinding(scanner, finding)) {
          const assetType = String(finding.id || 'inventory');
          const value = String(finding.url || finding.name || 'inventory');
          if (this.insertObservation(scanId, scanner, assetType, value, finding)) observationCount++;
          continue;
        }

        const source = buildFingerprintSource(scanner, finding);
        const fingerprint = computeFindingFingerprint(source);

        let canonicalKey: string | null = null;
        if (severity !== 'info') {
          const signature = flawSignature(finding);
          const location = normalizeLocation(source);
          const param = (source.param || '').toLowerCase();
          const rawKey = `dedupe:v1:${signature}:${location}:${param}`;
          canonicalKey = crypto.createHash('sha256').update(rawKey).digest('hex');
        }

        if (canonicalKey && existingKeys.has(canonicalKey)) {
          duplicateCount++;
          this.insertObservation(scanId, scanner, 'duplicate-finding', canonicalKey, {
            scanner,
            duplicateName: finding.name,
            duplicateUrl: finding.url,
            keptOnce: true
          });
          continue;
        }

        finding.fingerprint = fingerprint;
        if (canonicalKey) finding.canonicalKey = canonicalKey;
        const evidencePayload = finding.evidence ?? (
          finding.httpRequest || finding.httpResponse
            ? {
                httpRequest: finding.httpRequest || undefined,
                httpResponse: finding.httpResponse || undefined,
                curlCommand: finding.curlCommand || undefined
              }
            : null
        );
        if (evidencePayload !== null && evidencePayload !== undefined) {
          finding.evidence = normalizeEvidence(evidencePayload);
        }
        const evidenceJson = normalizeEvidence(evidencePayload) || null;

        stmt.run(
          scanId,
          scanner,
          source.type,
          source.name,
          severity,
          String(finding.url || ''),
          String(finding.description || ''),
          JSON.stringify(finding),
          fingerprint,
          canonicalKey,
          evidenceJson
        );
        if (canonicalKey) existingKeys.add(canonicalKey);
        insertedFindings.push(finding);
      }
    });

    insertMany(findings);

    return { insertedFindings, observationCount, duplicateCount };
  }

  private decodeFindingRow(row: Record<string, unknown>): Record<string, unknown> {
    const parsed = JSON.parse(String(row.rawJson || '{}')) as Record<string, unknown>;
    parsed._dbId = row.id;
    parsed.fingerprint = row.fingerprint;
    if (row.canonicalKey) parsed.canonicalKey = row.canonicalKey;
    if (row.evidenceJson) {
      try {
        const evidence = JSON.parse(String(row.evidenceJson));
        parsed.evidence = typeof evidence === 'string' ? evidence : normalizeEvidence(evidence);
      } catch {
        parsed.evidence = String(row.evidenceJson);
      }
    } else if (parsed.evidence && typeof parsed.evidence === 'object') {
      parsed.evidence = normalizeEvidence(parsed.evidence);
    }
    return parsed;
  }

  getFindingsPaginated(scanId: string, options: { page?: number, limit?: number, severity?: string, scanner?: string, search?: string }) {
    const page = options.page || 1;
    const limit = options.limit || 100;
    const offset = (page - 1) * limit;

    let query = 'SELECT * FROM findings WHERE scanId = ?';
    let countQuery = 'SELECT COUNT(*) as total FROM findings WHERE scanId = ?';
    const params: unknown[] = [scanId];

    if (options.severity && options.severity !== 'all') {
      query += ' AND severity = ?';
      countQuery += ' AND severity = ?';
      params.push(options.severity);
    }
    if (options.scanner && options.scanner !== 'all') {
      query += ' AND scanner = ?';
      countQuery += ' AND scanner = ?';
      params.push(options.scanner);
    }
    if (options.search) {
      query += ' AND (name LIKE ? OR url LIKE ? OR type LIKE ?)';
      countQuery += ' AND (name LIKE ? OR url LIKE ? OR type LIKE ?)';
      const searchParam = `%${options.search}%`;
      params.push(searchParam, searchParam, searchParam);
    }

    query += ` ORDER BY 
      CASE severity 
        WHEN 'critical' THEN 1 
        WHEN 'high' THEN 2 
        WHEN 'medium' THEN 3 
        WHEN 'low' THEN 4 
        WHEN 'info' THEN 5 
        ELSE 6 
      END, id DESC`;

    query += ' LIMIT ? OFFSET ?';
    
    const items = this.db.prepare(query).all(...params, limit, offset);
    const countRow = this.db.prepare(countQuery).get(...params) as Record<string, unknown>;

    return {
      findings: items.map((rowRaw: unknown) => this.decodeFindingRow(rowRaw as Record<string, unknown>)),
      total: countRow.total,
      page,
      limit
    };
  }

  getFindings(scanId: string) {
    return this.db.prepare('SELECT * FROM findings WHERE scanId = ?').all(scanId)
      .map((rowRaw: unknown) => this.decodeFindingRow(rowRaw as Record<string, unknown>));
  }

  // Screenshot evidence
  insertScreenshot(input: {
    scanId: string;
    url: string;
    filePath: string;
    status: 'CAPTURED' | 'FAILED';
    reason?: string;
    width?: number;
    height?: number;
    bytes?: number;
    capturedAt?: string;
  }): number {
    const result = this.db.prepare(`
      INSERT INTO scan_screenshots (scanId, url, filePath, status, reason, width, height, bytes, capturedAt, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(scanId, url) DO UPDATE SET
        filePath = excluded.filePath,
        status = excluded.status,
        reason = excluded.reason,
        width = excluded.width,
        height = excluded.height,
        bytes = excluded.bytes,
        capturedAt = excluded.capturedAt,
        createdAt = excluded.createdAt
    `).run(
      input.scanId,
      input.url,
      input.filePath,
      input.status,
      input.reason ?? null,
      input.width ?? null,
      input.height ?? null,
      input.bytes ?? null,
      input.capturedAt ?? null,
      new Date().toISOString()
    );
    if (result.changes > 0 && result.lastInsertRowid) return Number(result.lastInsertRowid);
    const row = this.db.prepare('SELECT id FROM scan_screenshots WHERE scanId = ? AND url = ?').get(input.scanId, input.url) as { id: number } | undefined;
    return row ? row.id : 0;
  }

  getScreenshots(scanId: string): Array<{
    id: number;
    scanId: string;
    url: string;
    filePath: string;
    status: string;
    reason: string | null;
    width: number | null;
    height: number | null;
    bytes: number | null;
    capturedAt: string | null;
    createdAt: string;
  }> {
    return this.db.prepare('SELECT * FROM scan_screenshots WHERE scanId = ? ORDER BY id ASC').all(scanId) as Array<{
      id: number;
      scanId: string;
      url: string;
      filePath: string;
      status: string;
      reason: string | null;
      width: number | null;
      height: number | null;
      bytes: number | null;
      capturedAt: string | null;
      createdAt: string;
    }>;
  }

  deleteScreenshots(scanId: string) {
    this.db.prepare('DELETE FROM scan_screenshots WHERE scanId = ?').run(scanId);
  }

  // Observations
  insertObservation(scanId: string, toolName: string, assetType: string, value: string, metadata: Record<string, unknown> = {}): boolean {
    const existing = this.db.prepare(
      'SELECT id FROM observations WHERE scanId = ? AND toolName = ? AND assetType = ? AND value = ? LIMIT 1'
    ).get(scanId, toolName, assetType, value);
    if (existing) return false;
    const stmt = this.db.prepare(`
      INSERT INTO observations (scanId, toolName, assetType, value, metadata, createdAt)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    stmt.run(scanId, toolName, assetType, value, JSON.stringify(metadata), new Date().toISOString());
    return true;
  }

  getObservations(scanId: string) {
    return this.db.prepare('SELECT * FROM observations WHERE scanId = ? ORDER BY id ASC').all(scanId) as Record<string, unknown>[];
  }

  getObservationCount(scanId: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS total FROM observations WHERE scanId = ?').get(scanId) as { total: number } | undefined;
    return row ? Number(row.total) : 0;
  }

  // Triage Decisions
  setTriageDecision(fingerprint: string, status: string, reason?: string, actor?: string, expiresAt?: string) {
    const stmt = this.db.prepare(`
      INSERT INTO triage_decisions (fingerprint, status, reason, actor, timestamp, expiresAt)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    stmt.run(fingerprint, status, reason || '', actor || 'operator', new Date().toISOString(), expiresAt || null);
  }

  getTriageDecisions(fingerprint?: string) {
    if (fingerprint) {
      return this.db.prepare('SELECT * FROM triage_decisions WHERE fingerprint = ? ORDER BY id DESC').all(fingerprint) as Record<string, unknown>[];
    }
    return this.db.prepare('SELECT * FROM triage_decisions ORDER BY id DESC').all() as Record<string, unknown>[];
  }

  /**
   * Latest non-expired triage decision for every fingerprinted finding in a scan.
   */
  getTriageDecisionsForScan(scanId: string) {
    return this.db.prepare(`
      SELECT f.fingerprint AS fingerprint, td.status AS status, td.reason AS reason,
             td.actor AS actor, td.timestamp AS timestamp, td.expiresAt AS expiresAt
      FROM (SELECT DISTINCT fingerprint FROM findings WHERE scanId = ? AND fingerprint IS NOT NULL) f
      JOIN triage_decisions td ON td.id = (
        SELECT latest.id FROM triage_decisions latest
        WHERE latest.fingerprint = f.fingerprint
        ORDER BY latest.timestamp DESC, latest.id DESC
        LIMIT 1
      )
      WHERE td.expiresAt IS NULL OR td.expiresAt > ?
      ORDER BY td.timestamp DESC
    `).all(scanId, new Date().toISOString()) as Record<string, unknown>[];
  }

  // Baseline Comparison
  compareWithBaseline(currentScanId: string, baselineScanId: string): BaselineComparisonResult {
    return BaselineComparator.compare(currentScanId, baselineScanId, this.db);
  }

  // AI Analysis Persistence
  insertAiAnalysis(analysis: {
    id: string;
    scanId: string;
    preset: string;
    provider: string;
    model: string;
    analysisText: string;
    contextVersion?: string;
    evidenceIds?: string[];
    createdAt?: string;
  }) {
    const stmt = this.db.prepare(`
      INSERT INTO ai_analyses (id, scanId, preset, provider, model, analysisText, contextVersion, evidenceIdsJson, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      analysis.id,
      analysis.scanId,
      analysis.preset,
      analysis.provider,
      analysis.model,
      analysis.analysisText,
      analysis.contextVersion || 'v1',
      JSON.stringify(analysis.evidenceIds || []),
      analysis.createdAt || new Date().toISOString()
    );
  }

  getAiAnalyses(scanId: string): Array<Record<string, unknown>> {
    return this.db.prepare('SELECT * FROM ai_analyses WHERE scanId = ? ORDER BY createdAt DESC, id DESC').all(scanId) as Array<Record<string, unknown>>;
  }

  getLatestAiAnalysis(scanId: string, preset?: string): Record<string, unknown> | null {
    if (preset) {
      const row = this.db.prepare('SELECT * FROM ai_analyses WHERE scanId = ? AND preset = ? ORDER BY createdAt DESC, id DESC LIMIT 1').get(scanId, preset);
      return (row as Record<string, unknown>) || null;
    }
    const row = this.db.prepare('SELECT * FROM ai_analyses WHERE scanId = ? ORDER BY createdAt DESC, id DESC LIMIT 1').get(scanId);
    return (row as Record<string, unknown>) || null;
  }
}

export const dbService = new DatabaseService();
