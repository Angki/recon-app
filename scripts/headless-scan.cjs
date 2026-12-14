#!/usr/bin/env node
// Launches the built Electron main process in headless scan mode.
// Run `npm run build` first; this wrapper never runs the dev server.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const mainEntry = path.join(root, 'dist-electron', 'main.js');

if (!fs.existsSync(mainEntry)) {
  console.error('dist-electron/main.js is missing. Run "npm run build" before using npm run scan.');
  process.exit(2);
}

let electronPath;
try {
  const resolved = require('electron');
  electronPath = typeof resolved === 'string' ? resolved : null;
} catch {
  electronPath = null;
}
if (!electronPath) {
  const executable = process.platform === 'win32' ? 'electron.exe' : 'electron';
  electronPath = path.join(root, 'node_modules', 'electron', 'dist', executable);
}
if (!fs.existsSync(electronPath)) {
  console.error('The Electron runtime was not found. Run "npm install" first.');
  process.exit(2);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.VITE_DEV_SERVER_URL;

// Electron on Windows aborts at native startup when a bare `http(s)://` argument
// is followed by more flags (before any JS runs, exit code 127/-1). Folding
// `--flag value` pairs into `--flag=value` keeps the URL out of Chromium's
// positional-argument handling; Node's parseArgs accepts both forms.
const VALUE_FLAGS = new Set(['--target', '--tools', '--config', '--scope', '--scope-file', '--format', '--output', '--timeout']);
function normalizeArgv(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (VALUE_FLAGS.has(arg) && i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
      out.push(`${arg}=${argv[i + 1]}`);
      i++;
    } else {
      out.push(arg);
    }
  }
  return out;
}

const child = spawn(electronPath, [root, '--headless', ...normalizeArgv(process.argv.slice(2))], {
  cwd: root,
  stdio: 'inherit',
  env,
  windowsHide: false
});

child.on('error', error => {
  console.error(`Could not start the Electron runtime: ${error.message}`);
  process.exit(4);
});

child.on('exit', (code, signal) => {
  if (signal) {
    console.error(`Headless scan terminated by ${signal}.`);
    process.exit(1);
  }
  process.exit(code === null ? 4 : code);
});
