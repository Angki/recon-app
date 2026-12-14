# Headless CLI scans

`npm run scan` runs the same scanner pipeline as the desktop app without opening a
window. It uses the existing engine adapters, engagement scope enforcement,
authentication profile vault, findings database, audit trail, notifications, and
report generators. There is no parallel scan implementation.

## Requirements

1. Install and build the app: `npm install` then `npm run build`.
2. Close the desktop app. Packaged builds hold a single-instance lock; a headless
   run refuses to start (exit code 2) while another instance owns the database.
3. Engine binaries must be available exactly as they are for the desktop app
   (the app-managed tool directory and Settings paths are used).

Development note: `npm run dev` bypasses the single-instance lock so Vite can
restart Electron. A development headless run therefore cannot prove it is the
only database writer. It skips crash recovery to avoid marking a live GUI scan
as interrupted, and stale non-terminal rows are reconciled the next time the
desktop app starts normally. If a headless run crashes in development, open the
desktop app once to reconcile those rows.

## Usage

```bash
npm run scan -- --target https://staging.example.com

npm run scan -- \
  --target https://staging.example.com \
  --tools nuclei,wapiti \
  --scope-file engagements/acme.json \
  --format json \
  --output reports/acme-latest.json \
  --timeout 7200 \
  --json
```

With a source checkout you can also invoke Electron directly:

```bash
node scripts/headless-scan.cjs --target example.com
```

`--target` is required. When no scheme is supplied, `https://` is assumed. Only
`http://` and `https://` targets are accepted, embedded credentials are rejected,
and the URL fragment is removed.

### Options

| Option | Description |
| --- | --- |
| `--target <url>` | Target URL (required). |
| `--tools <list>` | Comma-separated engine ids. Default `nuclei,wapiti` unless the config file sets `tools`. |
| `--config <file>` | JSON object merged into the scan configuration. CLI flags win for `tools` and `scope`. Max 1 MiB. |
| `--scope <json>` | Inline engagement scope JSON. |
| `--scope-file <file>` | Engagement scope JSON file. Mutually exclusive with `--scope`. |
| `--format <format>` | `html`, `md`, `json`, `sarif`, `pdf`, or `csv`. Default `html`; inferred from `--output` when possible. |
| `--output <path>` | Copy the generated report to this path (parent folders are created, existing files are overwritten). |
| `--timeout <seconds>` | Overall scan deadline. Default 3600, minimum 30, maximum 86400. |
| `--json` | Print one JSON summary line to stdout. Progress stays on stderr. |
| `--verbose` | Stream raw engine output to stderr. It can contain target URLs; use with care. |
| `--quiet` | Suppress progress output. The final summary is still printed. |
| `--help`, `-h` | Print usage. |
| `--version` | Print the application version. |

### Scope file

Scope is validated before the scan starts. Only HTTP(S) URLs, domains, and paths
are accepted; malformed rules abort the run instead of being silently ignored.

```json
{
  "id": "acme-q4",
  "name": "ACME Q4 assessment",
  "targetCanonical": "https://staging.example.com/",
  "allowlistDomains": ["staging.example.com", "*.staging.example.com"],
  "allowlistPrefixes": ["https://staging.example.com/app"],
  "excludedPaths": ["/logout", "/delete-account"],
  "excludedQueryParams": ["destroy", "logout"],
  "budget": {
    "maxTotalRequests": 5000,
    "maxRequestsPerHost": 2000,
    "maxDurationMinutes": 120,
    "rateLimitPerSecond": 5,
    "maxConcurrencyPerHost": 2
  }
}
```

### Scan config file

```json
{
  "executionMode": "pipeline",
  "timeoutMinutes": 60,
  "authProfileId": "profile-id-from-the-desktop-app",
  "activeValidation": { "enabled": false }
}
```

Authentication profiles are referenced by id. Tokens and headers stay in the
encrypted vault and are never accepted as CLI arguments or printed in summaries.
`executionMode` accepts `pipeline` (default) or `concurrent`.

## Output and exit codes

The final human summary lists the aggregate status, scan id, duration, finding
counts, coverage status and limitation, per-engine statuses, and the report path.
With `--json`, stdout contains exactly one JSON object; diagnostics and progress
go to stderr. The JSON summary includes `status`, `scanId`, sanitized `target`,
`findings`, `coverage`, `report`, `timedOut`, `interrupted`, and `exitCode`.

| Code | Meaning |
| --- | --- |
| `0` | Scan reached `COMPLETED` (full engine coverage) and the report was written. |
| `1` | Terminal but incomplete: `PARTIAL`, `FAILED`, `CANCELLED`, `STOPPED`, `INTERRUPTED`, or `SKIPPED`. |
| `2` | Invalid arguments, unreadable config/scope, or the scan could not start (scope refusal, missing engine, active tool lock, etc.). |
| `3` | The overall timeout elapsed; the scan was stopped. |
| `4` | Internal failure or report generation/copy failure. |
| `130` | Interrupted with Ctrl+C; the scan was stopped. |

`PARTIAL` is deliberately not treated as success: a degraded engine means the
coverage claim would be false. Check `coverage.limitation` and per-engine
statuses in the JSON summary or the desktop app.

When a timeout or interrupt occurs, the CLI stops the engines and persists a
truthful `STOPPED` state for any engine that did not finish. It never rewrites a
scan that already reached a terminal outcome.

Reports are written to
`Documents/SecOpsScans/reports/<scanId>/`, then copied to `--output` if given.
Finding evidence may be sensitive; store and share reports accordingly.

Configured desktop notifications and the completion webhook fire for headless
scans just as they do for desktop scans. The CLI waits for webhook delivery
before exiting, up to the webhook service's own 10-second timeout.

## Windows Electron argument quirk

When Electron for Windows is launched directly and a bare URL appears as a
separate option value (e.g. `--target https://example.com`) followed by any
further flags, the process aborts inside Chromium's native startup — before any
application code runs — with exit code 127 or -1 and no output. This is not a
scan failure. `npm run scan` avoids it automatically by folding `--flag value`
pairs into `--flag=value`. When invoking `electron . --headless` directly, use
the `=` form and put `--target` last:

```bat
electron . --headless --tools httpx --timeout 600 --target=https://example.com
```

## Packaged Windows builds

The installed executable is a GUI-subsystem app. Launching it directly from
`cmd.exe` does not give it an interactive console, so progress text is not
guaranteed to appear. For packaged automation, run it with `start /wait` to
obtain the exit code and use `--output` to collect the report:

```bat
start /wait "" "Recon App.exe" --headless --target=https://example.com --format json --output C:\reports\example.json --json
echo Exit code: %ERRORLEVEL%
```

Stdout may still be unavailable in that mode. The source-checkout command
`npm run scan` is the supported path when console output or `--json` streaming
is required.
