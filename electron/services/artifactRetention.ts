import fs from 'node:fs';
import path from 'node:path';
import { settingsStore } from './settings';
import { storage } from './storage';
import { logger } from './logger';

const PRESERVED_FILE = /^(scan_metadata\.json|ai_analysis\.txt|discovered_(?:hosts|endpoints)\.txt|Executive_Report_.*\.(?:html|pdf)|SECURITY_REPORT_.*\.md|findings_.*\.(?:json|sarif))$/i;
const ACTIVE_STATES = new Set(['RUNNING', 'QUEUED', 'VALIDATING', 'PARSING']);

export interface RetentionResult {
  scansScanned: number;
  scansPruned: number;
  removedFiles: number;
  freedBytes: number;
  totalBytes: number;
  overBudget: boolean;
}

export interface StorageUsage {
  totalBytes: number;
  scans: Array<{ scanId: string; bytes: number; lastModified: string }>;
}

interface ScanArtifacts {
  scanId: string;
  dir: string;
  bytes: number;
  lastModifiedMs: number;
  active: boolean;
}

function directorySize(target: string): number {
  let total = 0;
  try {
    const stats = fs.statSync(target);
    if (stats.isFile()) return stats.size;
    if (!stats.isDirectory()) return 0;
    for (const entry of fs.readdirSync(target)) {
      total += directorySize(path.join(target, entry));
    }
  } catch {
    // Files can disappear while a scan is still writing; ignore them.
  }
  return total;
}

function removePath(target: string): { files: number; bytes: number } {
  const bytes = directorySize(target);
  let files: number;
  try {
    const stats = fs.statSync(target);
    if (stats.isDirectory()) {
      const countFiles = (dir: string): number => {
        let count = 0;
        for (const entry of fs.readdirSync(dir)) {
          const full = path.join(dir, entry);
          const entryStats = fs.statSync(full);
          count += entryStats.isDirectory() ? countFiles(full) : 1;
        }
        return count;
      };
      files = countFiles(target);
    } else {
      files = 1;
    }
    fs.rmSync(target, { recursive: true, force: true });
  } catch (err: unknown) {
    logger.warn(`Artifact retention could not remove ${target}: ${err instanceof Error ? err.message : String(err)}`);
    return { files: 0, bytes: 0 };
  }
  return { files, bytes };
}

export class ArtifactRetentionService {
  private reportsDir: string;

  constructor(reportsDir: string = storage.getReportsDir()) {
    this.reportsDir = reportsDir;
  }

  private scanDirs(): ScanArtifacts[] {
    if (!fs.existsSync(this.reportsDir)) return [];
    const scans: ScanArtifacts[] = [];
    for (const entry of fs.readdirSync(this.reportsDir)) {
      const dir = path.join(this.reportsDir, entry);
      let stats: fs.Stats;
      try {
        stats = fs.statSync(dir);
      } catch {
        continue;
      }
      if (!stats.isDirectory()) continue;

      let status = '';
      let startedAt = '';
      try {
        const metadata = JSON.parse(fs.readFileSync(path.join(dir, 'scan_metadata.json'), 'utf8')) as Record<string, unknown>;
        status = String(metadata.status || '').toUpperCase();
        startedAt = String(metadata.startTime || '');
      } catch {
        // Missing metadata is treated as an inactive legacy directory.
      }
      const startedMs = Date.parse(startedAt);
      scans.push({
        scanId: entry,
        dir,
        bytes: directorySize(dir),
        lastModifiedMs: Number.isFinite(startedMs) ? startedMs : stats.mtimeMs,
        active: ACTIVE_STATES.has(status)
      });
    }
    return scans;
  }

  getUsage(): StorageUsage {
    const scans = this.scanDirs().map(scan => ({
      scanId: scan.scanId,
      bytes: scan.bytes,
      lastModified: new Date(scan.lastModifiedMs).toISOString()
    }));
    return {
      totalBytes: scans.reduce((sum, scan) => sum + scan.bytes, 0),
      scans: scans.sort((a, b) => b.bytes - a.bytes)
    };
  }

  private pruneScan(scan: ScanArtifacts): { files: number; bytes: number } {
    let files = 0;
    let bytes = 0;
    for (const entry of fs.readdirSync(scan.dir)) {
      if (PRESERVED_FILE.test(entry)) continue;
      const removed = removePath(path.join(scan.dir, entry));
      files += removed.files;
      bytes += removed.bytes;
    }
    if (files > 0) {
      logger.info(`Artifact retention pruned ${files} file(s) / ${(bytes / 1024 / 1024).toFixed(1)} MB from ${scan.scanId}`);
    }
    return { files, bytes };
  }

  enforce(options: { days?: number; maxBytes?: number; now?: number } = {}): RetentionResult {
    const settings = settingsStore.get();
    const days = options.days ?? settings.artifactRetentionDays ?? 30;
    const maxMb = settings.artifactRetentionMaxMb ?? 2048;
    const maxBytes = options.maxBytes ?? (maxMb > 0 ? maxMb * 1024 * 1024 : 0);
    const now = options.now ?? Date.now();
    const cutoff = days > 0 ? now - days * 24 * 60 * 60 * 1000 : null;

    const scans = this.scanDirs();
    let removedFiles = 0;
    let freedBytes = 0;
    let scansPruned = 0;

    for (const scan of scans) {
      if (scan.active || cutoff === null || scan.lastModifiedMs >= cutoff) continue;
      const removed = this.pruneScan(scan);
      if (removed.files > 0) {
        scansPruned++;
        removedFiles += removed.files;
        freedBytes += removed.bytes;
      }
    }

    let totalBytes = scans.reduce((sum, scan) => sum + scan.bytes, 0) - freedBytes;
    if (maxBytes > 0 && totalBytes > maxBytes) {
      const candidates = scans
        .filter(scan => !scan.active)
        .sort((a, b) => a.lastModifiedMs - b.lastModifiedMs);
      for (const scan of candidates) {
        if (totalBytes <= maxBytes) break;
        const removed = this.pruneScan(scan);
        if (removed.files > 0) {
          scansPruned++;
          removedFiles += removed.files;
          freedBytes += removed.bytes;
          totalBytes -= removed.bytes;
        }
      }
    }

    const result: RetentionResult = {
      scansScanned: scans.length,
      scansPruned,
      removedFiles,
      freedBytes,
      totalBytes: Math.max(0, totalBytes),
      overBudget: maxBytes > 0 && totalBytes > maxBytes
    };
    if (freedBytes > 0 || result.overBudget) {
      logger.info(`Artifact retention finished: ${removedFiles} file(s), ${(freedBytes / 1024 / 1024).toFixed(1)} MB freed, ${(result.totalBytes / 1024 / 1024).toFixed(1)} MB remaining${result.overBudget ? ' (still over budget)' : ''}`);
    }
    return result;
  }
}

export const artifactRetention = new ArtifactRetentionService();
