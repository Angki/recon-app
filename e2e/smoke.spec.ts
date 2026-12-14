import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';

let app: ElectronApplication;
let testHome: string;

test.beforeAll(async () => {
  testHome = fs.mkdtempSync(path.join(os.tmpdir(), 'recon-e2e-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: testHome,
    USERPROFILE: testHome,
    APPDATA: path.join(testHome, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(testHome, 'AppData', 'Local')
  };
  delete env.ELECTRON_RUN_AS_NODE;

  app = await electron.launch({
    args: ['.'],
    cwd: path.resolve(__dirname, '..'),
    env
  });
});

test.afterAll(async () => {
  await app?.close();
  try {
    fs.rmSync(testHome, { recursive: true, force: true });
  } catch {
    // Windows may briefly retain handles; the OS temp cleaner can collect it.
  }
});

async function dismissStartupDialog(window: Page) {
  const closeButton = window.getByRole('button', { name: 'Tutup' });
  if (await closeButton.isVisible().catch(() => false)) {
    await closeButton.click();
  }
}

test('launches without a blank window and navigates core views', async () => {
  const window = await app.firstWindow();
  const pageErrors: string[] = [];
  window.on('pageerror', error => pageErrors.push(error.message));

  await expect(window).toHaveTitle(/SecOps Recon/);
  await expect(window.getByRole('heading', { name: 'SecOps Recon', exact: true })).toBeVisible();
  await expect(window.getByRole('link', { name: 'System Settings' })).toBeVisible();
  await dismissStartupDialog(window);

  await window.getByRole('link', { name: '6. Retests, Baselines, and Compliance Reports' }).click();
  await expect(window.getByRole('heading', { name: 'Assessment History' })).toBeVisible();

  await window.getByRole('link', { name: 'System Settings' }).click();
  await expect(window.getByRole('heading', { name: 'Configuration & Engines' })).toBeVisible();
  await expect(window.getByRole('heading', { name: 'Database Backups' })).toBeVisible();

  await window.getByRole('link', { name: 'Automation and continuous monitoring' }).click();
  await expect(window.getByRole('heading', { name: 'Automation & Continuous Monitoring' })).toBeVisible();
  await expect(window.getByRole('heading', { name: 'Scan queue' })).toBeVisible();
  await expect(window.getByRole('heading', { name: 'Recurring monitoring schedules' })).toBeVisible();

  await window.getByRole('link', { name: 'Risk trends and exploit intelligence' }).click();
  await expect(window.getByRole('heading', { name: 'Risk Trend & Exploit Intelligence' })).toBeVisible();

  expect(pageErrors).toEqual([]);
});

test('creates a verified database backup through the IPC bridge', async () => {
  const window = await app.firstWindow();
  await dismissStartupDialog(window);
  if (!window.url().includes('/settings')) {
    await window.getByRole('link', { name: 'System Settings' }).click();
  }
  await expect(window.getByRole('heading', { name: 'Database Backups' })).toBeVisible();

  await window.getByRole('button', { name: 'Create backup' }).click();
  await expect(window.getByText(/Backup created: recon_app_backup_.*\.sqlite/)).toBeVisible();
  await expect(window.getByText(/recon_app_backup_.*\.sqlite/).first()).toBeVisible();
});
