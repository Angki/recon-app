import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import electron from 'vite-plugin-electron';
import renderer from 'vite-plugin-electron-renderer';
import tailwindcss from '@tailwindcss/vite';

// Production builds run from file:// and never call remote services directly:
// all network work happens in the main process over IPC. Development needs the
// Vite HMR socket and its injected inline preamble.
function cspPlugin(): Plugin {
  const productionPolicy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "worker-src 'self'",
    "manifest-src 'self'"
  ].join('; ');
  const developmentPolicy = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'self' ws: http: https:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
    "frame-src 'none'"
  ].join('; ');

  return {
    name: 'recon-inject-csp',
    transformIndexHtml(html, ctx) {
      return html.replace('__CSP_POLICY__', ctx.server ? developmentPolicy : productionPolicy);
    }
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  server: {
    port: 5173,
    watch: {
      ignored: [
        '**/reports/**',
        '**/backups/**',
        '**/*.sqlite*',
        '**/*.log',
        '**/*.crlfsuite',
        '**/*.scan',
        '**/.staging/**'
      ]
    }
  },
  plugins: [
    cspPlugin(),
    tailwindcss(),
    react(),
    electron([
      {
        // Main-Process entry file of the Electron App.
        entry: 'electron/main.ts',
        vite: {
          build: {
            rollupOptions: {
              external: ['better-sqlite3', 'playwright', 'playwright-core'],
            },
          },
        },
      },
      {
        entry: 'electron/preload.ts',
        onstart(options) {
          // Notify the Renderer-Process to reload the page when the Preload-Scripts build is complete, 
          // instead of restarting the entire Electron App.
          options.reload()
        },
      },
    ]),
    renderer(),
  ],
});
