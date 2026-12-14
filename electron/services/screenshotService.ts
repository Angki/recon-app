import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { dbService } from './database';
import { logger } from './logger';
import { settingsStore } from './settings';
import { storage } from './storage';
import { ScopeEnforcer, type EngagementScope } from './workspace/scopeEnforcement';

export const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;
const CAPTURE_WIDTH = 1280;
const CAPTURE_HEIGHT = 800;
const CAPTURE_SETTLE_MS = 750;
const TERMINAL_SCAN_STATES = new Set(['COMPLETED', 'PARTIAL']);
const DESTRUCTIVE_PATH = /(?:^|\/)(logout|log-out|signout|sign-out|delete|remove|destroy|revoke)(?:\/|$)/i;

export interface CapturedImage {
  data: Buffer;
  width: number;
  height: number;
}

export interface ScreenshotBackend {
  capture(url: string, options: { timeoutMs: number; width: number; height: number }): Promise<CapturedImage>;
}

export interface ScreenshotPublicRecord {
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
  records: ScreenshotPublicRecord[];
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, onTimeout: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(new Error(`Screenshot navigation timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

/** Offscreen Chromium capture; only available inside the real Electron runtime. */
export class ElectronScreenshotBackend implements ScreenshotBackend {
  async capture(url: string, options: { timeoutMs: number; width: number; height: number }): Promise<CapturedImage> {
    const { BrowserWindow } = await import('electron');
    if (!BrowserWindow) {
      throw new Error('Screenshot capture requires the Electron runtime (BrowserWindow unavailable).');
    }
    const partition = `recon-screenshot-${crypto.randomUUID()}`;
    let captureWindow: InstanceType<typeof BrowserWindow> | undefined;
    try {
      captureWindow = new BrowserWindow({
        show: false,
        width: options.width,
        height: options.height,
        webPreferences: {
          offscreen: true,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          backgroundThrottling: false,
          partition
        }
      });
      captureWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      captureWindow.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));

      await withTimeout(
        captureWindow.loadURL(url),
        options.timeoutMs,
        () => {
          try {
            captureWindow?.webContents.stop();
          } catch {
            // The window may already be gone.
          }
        }
      );
      await new Promise(resolve => setTimeout(resolve, CAPTURE_SETTLE_MS));
      const image = await captureWindow.webContents.capturePage();
      const size = image.getSize();
      const data = image.toPNG();
      return { data, width: size.width, height: size.height };
    } finally {
      captureWindow?.destroy();
    }
  }
}

export class ScreenshotService {
  private readonly backend: ScreenshotBackend;

  constructor(backend: ScreenshotBackend = new ElectronScreenshotBackend()) {
    this.backend = backend;
  }

  private captureDir(scanId: string): string {
    return path.join(storage.getScanDir(scanId), 'screenshots');
  }

  private scopeOf(scan: Record<string, unknown>): EngagementScope | undefined {
    const config = scan.config;
    if (!config || typeof config !== 'object') return undefined;
    const scope = (config as Record<string, unknown>).scope;
    return scope && typeof scope === 'object' ? scope as EngagementScope : undefined;
  }

  private collectTargets(scan: Record<string, unknown>, maxCount: number): { targets: string[]; eligible: number } {
    const target = typeof scan.target === 'string' ? scan.target : '';
    let targetOrigin = '';
    try {
      targetOrigin = new URL(target).origin;
    } catch {
      return { targets: [], eligible: 0 };
    }
    const scope = this.scopeOf(scan);
    const seen = new Set<string>();
    const add = (raw: unknown) => {
      if (typeof raw !== 'string') return;
      try {
        const url = new URL(raw);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
        url.hash = '';
        if (DESTRUCTIVE_PATH.test(url.pathname)) return;
        if (scope) {
          if (!ScopeEnforcer.isUrlInScope(url.href, scope).inScope) return;
        } else if (url.origin !== targetOrigin) {
          return;
        }
        seen.add(url.href);
      } catch {
        // Malformed URLs are not capturable.
      }
    };

    add(target);
    const scanId = String(scan.scanId || '');
    if (scanId) {
      const rows = dbService.getRawDatabase().prepare(
        "SELECT DISTINCT url FROM endpoints WHERE scanId = ? AND inScope = 1 AND method = 'GET' ORDER BY id LIMIT 50"
      ).all(scanId) as Array<{ url: string }>;
      for (const row of rows) add(row.url);
    }

    const urls = [...seen];
    return { targets: urls.slice(0, maxCount), eligible: urls.length };
  }

  private publicRecords(scanId: string): ScreenshotPublicRecord[] {
    return dbService.getScreenshots(scanId).map(row => ({
      id: row.id,
      scanId: row.scanId,
      url: row.url,
      status: row.status === 'CAPTURED' ? 'CAPTURED' : 'FAILED',
      reason: row.reason,
      width: row.width,
      height: row.height,
      bytes: row.bytes,
      capturedAt: row.capturedAt,
      exists: row.status === 'CAPTURED' && Boolean(row.filePath) && fs.existsSync(row.filePath)
    }));
  }

  private summary(scanId: string, input: Omit<ScreenshotCaptureSummary, 'scanId' | 'records'>): ScreenshotCaptureSummary {
    return { scanId, ...input, records: this.publicRecords(scanId) };
  }

  list(scanId: string): ScreenshotPublicRecord[] {
    return this.publicRecords(scanId);
  }

  async captureForScan(scanId: string, options: { force?: boolean } = {}): Promise<ScreenshotCaptureSummary> {
    const settings = settingsStore.get();
    const enabled = settings.screenshotCapture === true;
    if (!enabled && !options.force) {
      return this.summary(scanId, { enabled: false, eligible: 0, selected: 0, captured: 0, failed: 0, skipped: 0, reason: 'Screenshot capture is disabled in settings.' });
    }

    const scan = dbService.getScanById(scanId);
    if (!scan) throw new Error(`Scan not found: ${scanId}`);
    const status = String(scan.status || '').toUpperCase();
    if (!TERMINAL_SCAN_STATES.has(status)) {
      return this.summary(scanId, { enabled, eligible: 0, selected: 0, captured: 0, failed: 0, skipped: 0, reason: `Screenshots require a completed scan (current status: ${status || 'UNKNOWN'}).` });
    }

    const existing = dbService.getScreenshots(scanId);
    if (!options.force && existing.length > 0) {
      return this.summary(scanId, {
        enabled,
        eligible: existing.length,
        selected: existing.length,
        captured: existing.filter(row => row.status === 'CAPTURED').length,
        failed: existing.filter(row => row.status !== 'CAPTURED').length,
        skipped: 0,
        reason: 'Screenshots were already captured for this scan.'
      });
    }

    const maxCount = Math.min(10, Math.max(1, Number(settings.screenshotMaxCount) || 3));
    const timeoutMs = Math.min(60_000, Math.max(5_000, Number(settings.screenshotTimeoutMs) || 15_000));
    const { targets, eligible } = this.collectTargets(scan as unknown as Record<string, unknown>, maxCount);

    const outDir = this.captureDir(scanId);
    if (options.force) {
      dbService.deleteScreenshots(scanId);
      fs.rmSync(outDir, { recursive: true, force: true });
    }
    fs.mkdirSync(outDir, { recursive: true });

    let captured = 0;
    let failed = 0;
    for (const [index, url] of targets.entries()) {
      const startedAt = Date.now();
      try {
        const image = await this.backend.capture(url, { timeoutMs, width: CAPTURE_WIDTH, height: CAPTURE_HEIGHT });
        if (!image.data.length) throw new Error('Chromium returned an empty screenshot buffer.');
        if (image.data.length > MAX_SCREENSHOT_BYTES) {
          throw new Error(`Screenshot is ${(image.data.length / 1024 / 1024).toFixed(1)} MB, exceeding the 5 MB limit.`);
        }
        const filename = `shot-${index + 1}-${crypto.createHash('sha1').update(url).digest('hex').slice(0, 8)}.png`;
        const filePath = path.join(outDir, filename);
        await fs.promises.writeFile(filePath, image.data);
        dbService.insertScreenshot({
          scanId,
          url,
          filePath,
          status: 'CAPTURED',
          width: image.width,
          height: image.height,
          bytes: image.data.length,
          capturedAt: new Date().toISOString()
        });
        captured++;
        logger.info(`Screenshot captured for ${scanId}: ${url} (${(image.data.length / 1024).toFixed(0)} KB, ${Date.now() - startedAt}ms)`);
      } catch (error: unknown) {
        failed++;
        const reason = error instanceof Error ? error.message : String(error);
        dbService.insertScreenshot({ scanId, url, filePath: '', status: 'FAILED', reason });
        logger.warn(`Screenshot capture failed for ${scanId} (${url}): ${reason}`);
      }
    }

    return this.summary(scanId, {
      enabled,
      eligible,
      selected: targets.length,
      captured,
      failed,
      skipped: Math.max(0, eligible - targets.length)
    });
  }

  async readScreenshot(scanId: string, screenshotId: number): Promise<{ dataUrl: string; record: ScreenshotPublicRecord }> {
    const row = dbService.getScreenshots(scanId).find(item => item.id === screenshotId);
    if (!row) throw new Error('Screenshot not found for this scan.');
    if (row.status !== 'CAPTURED' || !row.filePath) throw new Error(row.reason || 'Screenshot capture did not produce an image.');
    const root = path.resolve(this.captureDir(scanId));
    const resolved = path.resolve(row.filePath);
    if (!resolved.startsWith(root + path.sep)) throw new Error('Screenshot path is outside the scan capture directory.');
    const stats = await fs.promises.stat(resolved);
    if (stats.size > MAX_SCREENSHOT_BYTES) throw new Error('Screenshot exceeds the 5 MB inline limit.');
    const data = await fs.promises.readFile(resolved);
    return {
      dataUrl: `data:image/png;base64,${data.toString('base64')}`,
      record: {
        id: row.id,
        scanId: row.scanId,
        url: row.url,
        status: 'CAPTURED',
        reason: null,
        width: row.width,
        height: row.height,
        bytes: row.bytes,
        capturedAt: row.capturedAt,
        exists: true
      }
    };
  }
}

export const screenshotService = new ScreenshotService();
