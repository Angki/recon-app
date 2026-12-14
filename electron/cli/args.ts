import path from 'node:path';
import { parseArgs } from 'node:util';
import type { EngagementScope, RequestBudget } from '../services/workspace/scopeEnforcement';

export const HEADLESS_FLAG = '--headless';
export const DEFAULT_TOOLS = ['nuclei', 'wapiti'] as const;
export const DEFAULT_TIMEOUT_SECONDS = 3600;
export const MIN_TIMEOUT_SECONDS = 30;
export const MAX_TIMEOUT_SECONDS = 86_400;
export const MAX_TOOLS = 32;
export const MAX_TARGET_LENGTH = 2048;
export const MAX_OUTPUT_LENGTH = 4096;
export const MAX_INPUT_FILE_BYTES = 1024 * 1024;
const MAX_SCOPE_JSON_LENGTH = 64 * 1024;
const MAX_SCOPE_ENTRIES = 200;
const MAX_SCOPE_ENTRY_LENGTH = 2048;
const TOOL_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

export const EXIT_COMPLETED = 0;
export const EXIT_INCOMPLETE = 1;
export const EXIT_USAGE = 2;
export const EXIT_TIMEOUT = 3;
export const EXIT_INTERNAL = 4;
export const EXIT_INTERRUPTED = 130;

export type HeadlessReportFormat = 'html' | 'md' | 'json' | 'sarif' | 'pdf' | 'csv';

export interface HeadlessOptions {
  target: string;
  tools?: string[];
  configPath?: string;
  scope?: EngagementScope;
  scopeFile?: string;
  format: HeadlessReportFormat;
  output?: string;
  timeoutSeconds: number;
  quiet: boolean;
  verbose: boolean;
  json: boolean;
}

export type HeadlessParseResult =
  | { kind: 'help' }
  | { kind: 'version' }
  | { kind: 'run'; options: HeadlessOptions }
  | { kind: 'error'; message: string };

const REPORT_FORMATS: readonly HeadlessReportFormat[] = ['html', 'md', 'json', 'sarif', 'pdf', 'csv'];

const FORMAT_BY_EXTENSION: Record<string, HeadlessReportFormat> = {
  '.html': 'html',
  '.htm': 'html',
  '.md': 'md',
  '.markdown': 'md',
  '.json': 'json',
  '.sarif': 'sarif',
  '.pdf': 'pdf',
  '.csv': 'csv'
};

export const HEADLESS_HELP = `Recon App - headless scan CLI

Usage:
  npm run scan -- --target <url> [options]
  electron . --headless --target=<url> [options]   (use the = form when invoking Electron directly)

Options:
  --target <url>          Target URL (https:// is assumed when the scheme is omitted)
  --tools <list>          Comma-separated engine ids (default: nuclei,wapiti)
  --config <file>         JSON scan options merged with CLI flags (max 1 MiB)
  --scope <json>          Inline engagement scope JSON
  --scope-file <file>     Engagement scope JSON file (max 1 MiB)
  --format <format>       Report format: html, md, json, sarif, pdf, csv (default: html)
  --output <path>         Copy the generated report to this path
  --timeout <seconds>     Maximum scan duration (default: 3600, min: 30, max: 86400)
  --json                  Print a single JSON summary to stdout
  --verbose               Stream engine output to stderr (may contain target URLs)
  --quiet                 Suppress progress output on stderr
  --help, -h              Show this help
  --version               Print the application version

Exit codes:
  0    Scan completed with full engine coverage
  1    Scan reached an incomplete or failed terminal state
  2    Invalid arguments, or the scan could not be started
  3    Scan exceeded --timeout and was stopped
  4    Internal or report-generation failure
  130  Interrupted by the operator (Ctrl+C)

Notes:
  - Only one Recon App instance may use the scan database at a time. Close the
    desktop app before running a headless scan; packaged builds enforce this.
  - Engine settings and authentication profiles are read from the local app state.
  - Config, scope, and authentication material are never printed.
  - Reports are written to the scan folder under Documents/SecOpsScans/reports.
`;

export function isHeadlessInvocation(argv: readonly string[]): boolean {
  return argv.includes(HEADLESS_FLAG);
}

export function isHeadlessInfoRequest(argv: readonly string[]): boolean {
  return argv.includes('--help') || argv.includes('-h') || argv.includes('--version');
}

const TERMINAL_SCAN_STATUSES = new Set(['COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED', 'STOPPED', 'INTERRUPTED', 'SKIPPED']);

export function isTerminalScanStatus(status: string): boolean {
  return TERMINAL_SCAN_STATUSES.has(String(status || '').toUpperCase());
}

export interface HeadlessExitInput {
  status: string;
  timedOut: boolean;
  interrupted: boolean;
  reportFailed: boolean;
}

export function exitCodeForScanResult(input: HeadlessExitInput): number {
  if (input.reportFailed) return EXIT_INTERNAL;
  if (String(input.status).toUpperCase() === 'COMPLETED') return EXIT_COMPLETED;
  if (input.interrupted) return EXIT_INTERRUPTED;
  if (input.timedOut) return EXIT_TIMEOUT;
  return EXIT_INCOMPLETE;
}

/** Display form of a target: origin + path only, so query tokens and fragments never reach logs. */
export function displayTarget(target: string): string {
  try {
    const parsed = new URL(target);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return target.split(/[?#]/, 1)[0] || target;
  }
}

export function normalizeTarget(raw: string): { target: string } | { error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { error: 'Target URL is empty.' };
  if (trimmed.length > MAX_TARGET_LENGTH) return { error: `Target URL is too long (max ${MAX_TARGET_LENGTH} characters).` };
  for (const char of trimmed) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return { error: 'Target URL contains control characters.' };
  }

  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { error: 'Target URL is not valid.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: 'Only http:// and https:// targets are supported.' };
  }
  if (!parsed.hostname) return { error: 'Target URL is missing a hostname.' };
  if (parsed.username || parsed.password) {
    return { error: 'Target URL must not contain embedded credentials.' };
  }
  parsed.hash = '';
  return { target: parsed.toString() };
}

export function validateToolNames(entries: unknown[]): { tools: string[] } | { error: string } {
  const tools: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (typeof entry !== 'string') return { error: 'Engine names must be strings.' };
    const tool = entry.trim();
    if (!tool) continue;
    if (!TOOL_NAME_PATTERN.test(tool)) return { error: `Invalid engine name '${tool.slice(0, 64)}'.` };
    const key = tool.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tools.push(tool);
  }
  if (tools.length === 0) return { error: 'At least one engine must be selected.' };
  if (tools.length > MAX_TOOLS) return { error: `At most ${MAX_TOOLS} engines can be selected.` };
  return { tools };
}

export function validateToolList(value: unknown): { tools: string[] } | { error: string } {
  if (!Array.isArray(value)) return { error: 'The "tools" setting must be an array of engine names.' };
  return validateToolNames(value);
}

function parseScopeStringArray(
  record: Record<string, unknown>,
  key: string,
  required: boolean
): { value: string[] } | { error: string } {
  const raw = record[key];
  if (raw === undefined || raw === null) {
    if (required) return { error: `scope.${key} is required.` };
    return { value: [] };
  }
  if (!Array.isArray(raw) || raw.length > MAX_SCOPE_ENTRIES) {
    return { error: `scope.${key} must be an array with at most ${MAX_SCOPE_ENTRIES} entries.` };
  }
  const value: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') return { error: `scope.${key} must contain only strings.` };
    const trimmed = entry.trim();
    if (!trimmed || trimmed.length > MAX_SCOPE_ENTRY_LENGTH) {
      return { error: `scope.${key} contains an invalid entry.` };
    }
    value.push(trimmed);
  }
  if (required && value.length === 0) return { error: `scope.${key} must not be empty.` };
  return { value };
}

function parseScopeBudget(value: unknown): { budget?: RequestBudget } | { error: string } {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { error: 'scope.budget must be an object.' };
  }
  const source = value as Record<string, unknown>;
  const budget: RequestBudget = {};
  for (const key of ['maxTotalRequests', 'maxRequestsPerHost', 'maxDurationMinutes', 'rateLimitPerSecond', 'maxConcurrencyPerHost'] as const) {
    const entry = source[key];
    if (entry === undefined) continue;
    if (typeof entry !== 'number' || !Number.isFinite(entry) || entry <= 0 || entry > 1_000_000_000) {
      return { error: `scope.budget.${key} must be a positive number.` };
    }
    budget[key] = entry;
  }
  return { budget: Object.keys(budget).length > 0 ? budget : undefined };
}

export function validateScopeObject(value: unknown, target: string): { scope: EngagementScope } | { error: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { error: 'Scope must be a JSON object.' };
  }
  const record = value as Record<string, unknown>;

  const domains = parseScopeStringArray(record, 'allowlistDomains', true);
  if ('error' in domains) return domains;
  for (const domain of domains.value) {
    if (domain === '*' || domain.includes('*') && !domain.startsWith('*.')) {
      return { error: `scope.allowlistDomains contains an unsupported wildcard '${domain}'.` };
    }
    if (/[/@\s]/.test(domain) || domain.length > 255) {
      return { error: `scope.allowlistDomains contains an invalid domain '${domain}'.` };
    }
  }

  const prefixes = parseScopeStringArray(record, 'allowlistPrefixes', false);
  if ('error' in prefixes) return prefixes;
  for (const prefix of prefixes.value) {
    try {
      const parsed = new URL(prefix);
      if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
        return { error: `scope.allowlistPrefixes contains an unsupported prefix '${prefix}'.` };
      }
    } catch {
      return { error: `scope.allowlistPrefixes contains an invalid URL '${prefix}'.` };
    }
  }

  const excludedPaths = parseScopeStringArray(record, 'excludedPaths', false);
  if ('error' in excludedPaths) return excludedPaths;
  for (const excluded of excludedPaths.value) {
    if (!excluded.startsWith('/')) {
      return { error: `scope.excludedPaths entries must start with '/': '${excluded}'.` };
    }
  }

  const excludedQueryParams = parseScopeStringArray(record, 'excludedQueryParams', false);
  if ('error' in excludedQueryParams) return excludedQueryParams;
  for (const param of excludedQueryParams.value) {
    if (/[=&\s]/.test(param)) {
      return { error: `scope.excludedQueryParams contains an invalid parameter name '${param}'.` };
    }
  }

  const budget = parseScopeBudget(record.budget);
  if ('error' in budget) return budget;

  const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim().slice(0, 256) : 'headless-engagement';
  const name = typeof record.name === 'string' && record.name.trim() ? record.name.trim().slice(0, 256) : id;
  const targetCanonical = typeof record.targetCanonical === 'string' && record.targetCanonical.trim()
    ? record.targetCanonical.trim().slice(0, MAX_TARGET_LENGTH)
    : target;

  return {
    scope: {
      id,
      name,
      targetCanonical,
      allowlistDomains: domains.value,
      ...(prefixes.value.length > 0 ? { allowlistPrefixes: prefixes.value } : {}),
      excludedPaths: excludedPaths.value,
      excludedQueryParams: excludedQueryParams.value,
      ...(budget.budget ? { budget: budget.budget } : {})
    }
  };
}

export function parseScopeJson(json: string, target: string): { scope: EngagementScope } | { error: string } {
  if (json.length > MAX_SCOPE_JSON_LENGTH) return { error: 'Inline scope JSON is too large.' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { error: 'Inline scope is not valid JSON.' };
  }
  return validateScopeObject(parsed, target);
}

export function inferFormatFromOutput(outputPath: string): HeadlessReportFormat | null {
  const lower = outputPath.toLowerCase();
  if (lower.endsWith('.sarif.json')) return 'sarif';
  const extension = path.extname(lower);
  return FORMAT_BY_EXTENSION[extension] ?? null;
}

function resolveInputPath(value: string, cwd: string, label: string): { path: string } | { error: string } {
  const trimmed = value.trim();
  if (!trimmed) return { error: `${label} requires a file path.` };
  if (trimmed.includes('\0')) return { error: `${label} path contains a null byte.` };
  if (trimmed.length > MAX_OUTPUT_LENGTH) return { error: `${label} path is too long.` };
  return { path: path.resolve(cwd, trimmed) };
}

function parseTimeout(raw: string | undefined): { seconds: number } | { error: string } {
  if (raw === undefined) return { seconds: DEFAULT_TIMEOUT_SECONDS };
  if (!/^\d+$/.test(raw.trim())) return { error: '--timeout must be a whole number of seconds.' };
  const seconds = Number(raw.trim());
  if (!Number.isSafeInteger(seconds) || seconds < MIN_TIMEOUT_SECONDS || seconds > MAX_TIMEOUT_SECONDS) {
    return { error: `--timeout must be between ${MIN_TIMEOUT_SECONDS} and ${MAX_TIMEOUT_SECONDS} seconds.` };
  }
  return { seconds };
}

export function parseHeadlessArgs(argv: readonly string[], cwd = process.cwd()): HeadlessParseResult {
  if (argv.includes('--help') || argv.includes('-h')) return { kind: 'help' };
  if (argv.includes('--version')) return { kind: 'version' };

  const flagIndex = argv.indexOf(HEADLESS_FLAG);
  const args = flagIndex >= 0 ? argv.slice(flagIndex) : [...argv];

  let values: {
    headless?: boolean;
    target?: string;
    tools?: string;
    config?: string;
    scope?: string;
    'scope-file'?: string;
    format?: string;
    output?: string;
    timeout?: string;
    quiet?: boolean;
    verbose?: boolean;
    json?: boolean;
  };
  try {
    const parsed = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: {
        headless: { type: 'boolean' },
        target: { type: 'string' },
        tools: { type: 'string' },
        config: { type: 'string' },
        scope: { type: 'string' },
        'scope-file': { type: 'string' },
        format: { type: 'string' },
        output: { type: 'string' },
        timeout: { type: 'string' },
        quiet: { type: 'boolean' },
        verbose: { type: 'boolean' },
        json: { type: 'boolean' }
      }
    });
    values = parsed.values;
  } catch (error: unknown) {
    return { kind: 'error', message: error instanceof Error ? error.message : 'Invalid arguments.' };
  }

  const rawTarget = values.target ?? '';
  const targetResult = normalizeTarget(rawTarget);
  if ('error' in targetResult) {
    return { kind: 'error', message: rawTarget.trim() ? targetResult.error : 'Missing required --target <url>.' };
  }

  let tools: string[] | undefined;
  if (values.tools !== undefined) {
    const toolsResult = validateToolNames(values.tools.split(','));
    if ('error' in toolsResult) return { kind: 'error', message: toolsResult.error };
    tools = toolsResult.tools;
  }

  let configPath: string | undefined;
  if (values.config !== undefined) {
    const resolved = resolveInputPath(values.config, cwd, '--config');
    if ('error' in resolved) return { kind: 'error', message: resolved.error };
    configPath = resolved.path;
  }

  if (values.scope !== undefined && values['scope-file'] !== undefined) {
    return { kind: 'error', message: 'Use either --scope or --scope-file, not both.' };
  }

  let scope: EngagementScope | undefined;
  if (values.scope !== undefined) {
    const scopeResult = parseScopeJson(values.scope, targetResult.target);
    if ('error' in scopeResult) return { kind: 'error', message: scopeResult.error };
    scope = scopeResult.scope;
  }

  let scopeFile: string | undefined;
  if (values['scope-file'] !== undefined) {
    const resolved = resolveInputPath(values['scope-file'], cwd, '--scope-file');
    if ('error' in resolved) return { kind: 'error', message: resolved.error };
    scopeFile = resolved.path;
  }

  let output: string | undefined;
  if (values.output !== undefined) {
    const resolved = resolveInputPath(values.output, cwd, '--output');
    if ('error' in resolved) return { kind: 'error', message: resolved.error };
    output = resolved.path;
  }

  let format: HeadlessReportFormat | undefined;
  if (values.format !== undefined) {
    const candidate = values.format.trim().toLowerCase();
    const normalized = candidate === 'markdown' ? 'md' : candidate;
    if (!REPORT_FORMATS.includes(normalized as HeadlessReportFormat)) {
      return { kind: 'error', message: `Unsupported --format '${values.format.slice(0, 32)}'. Use html, md, json, sarif, pdf, or csv.` };
    }
    format = normalized as HeadlessReportFormat;
  } else if (output) {
    const inferred = inferFormatFromOutput(output);
    if (!inferred) {
      return { kind: 'error', message: 'Cannot infer the report format from --output; pass --format explicitly.' };
    }
    format = inferred;
  } else {
    format = 'html';
  }

  const timeout = parseTimeout(values.timeout);
  if ('error' in timeout) return { kind: 'error', message: timeout.error };

  return {
    kind: 'run',
    options: {
      target: targetResult.target,
      ...(tools ? { tools } : {}),
      ...(configPath ? { configPath } : {}),
      ...(scope ? { scope } : {}),
      ...(scopeFile ? { scopeFile } : {}),
      format,
      ...(output ? { output } : {}),
      timeoutSeconds: timeout.seconds,
      quiet: Boolean(values.quiet),
      verbose: Boolean(values.verbose),
      json: Boolean(values.json)
    }
  };
}
