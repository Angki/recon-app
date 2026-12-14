import { app, BrowserWindow, session, shell } from 'electron';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { isHeadlessInfoRequest, isHeadlessInvocation } from './cli/args';
import { logger } from './services/logger';
import './ipc';

// Prepend tool binary directories to process.env.PATH on app startup
const binDir = path.join(os.homedir(), 'AppData', 'Roaming', 'ReconApp', 'bin');
const goBin = path.join(os.homedir(), 'go', 'bin');
const extraToolDirs = [
  binDir,
  goBin,
  path.join(os.homedir(), 'AppData', 'Roaming', 'Python', 'Python314', 'Scripts'),
  path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Python', 'Python312', 'Scripts'),
  'C:\\Python314\\Scripts',
  'C:\\Program Files (x86)\\Nmap',
  'C:\\Program Files\\Nmap',
  'C:\\Program Files\\ZAP\\Zed Attack Proxy',
];

const existingDirs = extraToolDirs.filter(d => fs.existsSync(d));
if (existingDirs.length > 0) {
  process.env.PATH = existingDirs.join(path.delimiter) + path.delimiter + (process.env.PATH || '');
}
process.env.PYTHONIOENCODING = 'utf-8';

// Disable Chromium network service sandbox on Windows only for local dev servers.
// Production builds keep the Chromium sandbox enabled.
const isDev = Boolean(process.env.VITE_DEV_SERVER_URL);
if (isDev && process.platform === 'win32') {
  app.commandLine.appendSwitch('disable-features', 'NetworkServiceSandbox');
}

const headlessMode = isHeadlessInvocation(process.argv);

type ScannerServiceRef = typeof import('./services/scanner')['scannerService'];
type ScanQueueRef = typeof import('./services/scanQueue')['scanQueue'];
let scannerServiceRef: ScannerServiceRef | null = null;
let scanQueueRef: ScanQueueRef | null = null;

let mainWindow: BrowserWindow | null = null;

function runStartupMaintenance() {
  void (async () => {
    try {
      const { artifactRetention } = await import('./services/artifactRetention');
      artifactRetention.enforce();
    } catch {
      // Maintenance must never block application startup.
    }
  })();
}

async function loadAuthVault() {
  try {
    const { ensureAuthProfilesLoaded } = await import('./services/workspace/authVault');
    await ensureAuthProfilesLoaded();
  } catch (error: unknown) {
    logger.warn(`Auth profile vault could not be unlocked: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function configureSessionSecurity() {
  const defaultSession = session.defaultSession;
  // The renderer only needs clipboard writes (copy buttons); deny everything else.
  defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(permission === 'clipboard-sanitized-write');
  });
  defaultSession.setPermissionCheckHandler((_webContents, permission) => {
    return permission === 'clipboard-sanitized-write';
  });
  defaultSession.setDevicePermissionHandler(() => false);
}

async function bootstrapWindow() {
  configureSessionSecurity();
  await loadAuthVault();
  const [{ scannerService }, { scanQueue }, { notificationService }] = await Promise.all([
    import('./services/scanner'),
    import('./services/scanQueue'),
    import('./services/notifications')
  ]);
  scannerServiceRef = scannerService;
  scanQueueRef = scanQueue;

  scannerService.onScanFinished(event => {
    void notificationService.handleScanFinished(event);
    void (async () => {
      try {
        const { screenshotService } = await import('./services/screenshotService');
        const summary = await screenshotService.captureForScan(event.scanId);
        if (summary.enabled && (summary.captured > 0 || summary.failed > 0) && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('scan:screenshots', { scanId: event.scanId, summary });
        }
      } catch (error: unknown) {
        logger.warn(`Screenshot evidence capture failed for ${event.scanId}: ${error instanceof Error ? error.message : String(error)}`);
      }
    })();
  });
  const window = createWindow();
  window.webContents.once('did-finish-load', () => scanQueue.start());
  runStartupMaintenance();

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1400,
    height: 900,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: !isDev,
    },
    titleBarStyle: 'hidden', // Sleek dashboard look
    titleBarOverlay: {
      color: '#0f172a',
      symbolColor: '#f8fafc',
    }
  });
  mainWindow = window;

  // Load the index.html of the app.
  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
    // Open the DevTools.
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.webContents.on('will-attach-webview', event => {
    event.preventDefault();
  });

  // Deny opening new secondary browser windows, route allowed http(s) links externally
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        shell.openExternal(url);
      }
    } catch {
      // ignore invalid URLs
    }
    return { action: 'deny' };
  });

  // Handle window navigation: prevent rogue navigation and allowlist external links
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    const isAllowedInternal = devUrl ? url.startsWith(devUrl) : url.startsWith('file://');
    if (!isAllowedInternal) {
      event.preventDefault();
      try {
        const parsed = new URL(url);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          shell.openExternal(url);
        }
      } catch {
        // ignore invalid URLs
      }
    }
  });

  return window;
}

// Headless scans never create a window. They hold the single-instance lock so a
// packaged desktop app and a CLI scan can never write the scan database at the
// same time; help/version skip the lock because they never touch the database.
if (headlessMode) {
  app.disableHardwareAcceleration();
  const infoOnly = isHeadlessInfoRequest(process.argv);

  if (!infoOnly && !app.requestSingleInstanceLock()) {
    process.stderr.write('[headless] Another Recon App instance is already running. Close it before running a headless scan.\n');
    app.exit(2);
  } else {
    if (!app.isPackaged) {
      // Development bypasses the desktop single-instance lock for Vite HMR, so a
      // headless run cannot prove it is the only database writer. Skip destructive
      // crash recovery instead of marking another live instance's engines interrupted.
      process.env.RECON_SKIP_DANGLING_RECOVERY = '1';
    }

    app.whenReady().then(async () => {
      try {
        const { runHeadlessCli } = await import('./cli/headless');
        const exitCode = await runHeadlessCli(process.argv, { version: app.getVersion() });
        app.exit(exitCode);
      } catch (error: unknown) {
        process.stderr.write(`[headless] Fatal error: ${error instanceof Error ? error.message : String(error)}\n`);
        app.exit(4);
      }
    });
  }
} else if (app.isPackaged) {
  // Enforce single-instance lock in production to prevent duplicate desktop apps.
  // In development, Vite manages lifecycle and HMR, so bypass to avoid file lock collisions (Error code 32).
  const gotTheLock = app.requestSingleInstanceLock();

  if (!gotTheLock) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    });

    app.whenReady().then(() => {
      void bootstrapWindow();
    });
  }
} else {
  app.whenReady().then(() => {
    void bootstrapWindow();
  });
}

app.on('window-all-closed', () => {
  // PDF report generation opens a hidden BrowserWindow in headless mode; its
  // closure must not quit the CLI before the summary and exit code are written.
  if (headlessMode) return;
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// Kill all child processes before the app quits to prevent orphans
app.on('before-quit', () => {
  try {
    scanQueueRef?.stop();
    scannerServiceRef?.killAll();
  } catch {
    // ignore
  }
});
