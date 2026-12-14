import { dbService } from './database';

export type ImportFormat = 'json' | 'csv';

export interface FindingsImportInput {
  scanId: string;
  format: ImportFormat;
  content: string;
  sourceName?: string;
}

export interface FindingsImportResult {
  total: number;
  inserted: number;
  duplicates: number;
  observations: number;
  skipped: number;
  warnings: string[];
}

export interface ParsedImport {
  findings: Record<string, unknown>[];
  total: number;
  skipped: number;
  warnings: string[];
}

export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_FINDINGS = 5_000;

const MAX_NAME_LENGTH = 500;
const MAX_URL_LENGTH = 2_048;
const MAX_DESCRIPTION_LENGTH = 20_000;
const MAX_EVIDENCE_LENGTH = 10_000;
const MAX_WARNING_COUNT = 20;

type ImportedField =
  | 'name'
  | 'severity'
  | 'url'
  | 'description'
  | 'type'
  | 'param'
  | 'cweId'
  | 'cveId'
  | 'evidence'
  | 'recommendation';

const FIELD_ALIASES: Record<ImportedField, string[]> = {
  name: ['name', 'title', 'finding', 'vulnerability', 'issue', 'alert'],
  severity: ['severity', 'risk', 'riskrating', 'criticality', 'severitylevel'],
  url: ['url', 'location', 'endpoint', 'host', 'target', 'asset', 'uri'],
  description: ['description', 'details', 'summary', 'note', 'notes', 'message'],
  type: ['type', 'category', 'vulnerabilitytype', 'plugin', 'check', 'class'],
  param: ['param', 'parameter', 'argument'],
  cweId: ['cwe', 'cweid', 'cwecode'],
  cveId: ['cve', 'cveid', 'cvecode'],
  evidence: ['evidence', 'proof', 'request', 'response', 'payload'],
  recommendation: ['recommendation', 'remediation', 'solution', 'fix', 'mitigation']
};

const ALIAS_LOOKUP = new Map<string, ImportedField>();
for (const [field, aliases] of Object.entries(FIELD_ALIASES) as Array<[ImportedField, string[]]>) {
  for (const alias of aliases) {
    ALIAS_LOOKUP.set(normalizeKey(alias), field);
  }
}

function normalizeKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function toText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

function recordFromJsonEntry(entry: Record<string, unknown>): Partial<Record<ImportedField, string>> {
  const record: Partial<Record<ImportedField, string>> = {};
  for (const [key, value] of Object.entries(entry)) {
    const field = ALIAS_LOOKUP.get(normalizeKey(key));
    if (!field) continue;
    const text = toText(value);
    if (text !== undefined) record[field] = text;
  }
  return record;
}

export function parseCsvRows(content: string): string[][] {
  const text = content.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (char !== '\r') {
      field += char;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function normalizeSeverity(raw: string | undefined, warnings: string[], label: string): string {
  const value = (raw || '').toLowerCase().trim();
  if (!value) return 'info';
  switch (value) {
    case 'critical':
    case 'crit':
      return 'critical';
    case 'high':
    case 'important':
      return 'high';
    case 'medium':
    case 'moderate':
    case 'warning':
      return 'medium';
    case 'low':
    case 'minor':
      return 'low';
    case 'info':
    case 'informational':
    case 'information':
    case 'none':
      return 'info';
    default:
      pushWarning(warnings, `${label}: unknown severity '${value}' was imported as info.`);
      return 'info';
  }
}

function pushWarning(warnings: string[], message: string): void {
  if (warnings.length < MAX_WARNING_COUNT) warnings.push(message);
  else if (warnings.length === MAX_WARNING_COUNT) warnings.push('Additional warnings were suppressed.');
}

function truncate(value: string, limit: number, warnings: string[], label: string, fieldName: string): string {
  if (value.length <= limit) return value;
  pushWarning(warnings, `${label}: ${fieldName} exceeded ${limit} characters and was truncated.`);
  return value.slice(0, limit);
}

function hasControlCharacters(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) return true;
  }
  return false;
}

function resolveUrl(raw: string | undefined, targetUrl: string): string {
  if (!raw) return '';
  const value = raw.trim();
  if (!value) return '';
  try {
    return new URL(value).toString();
  } catch {
    try {
      return new URL(value, targetUrl).toString();
    } catch {
      return value;
    }
  }
}

function buildFinding(
  record: Partial<Record<ImportedField, string>>,
  options: { label: string; targetUrl: string; sourceName: string; format: ImportFormat; importedAt: string; index: number },
  warnings: string[]
): Record<string, unknown> | null {
  const name = (record.name || '').trim();
  if (!name) {
    pushWarning(warnings, `${options.label}: skipped because no finding name/title was provided.`);
    return null;
  }
  const severity = normalizeSeverity(record.severity, warnings, options.label);

  let url = resolveUrl(record.url, options.targetUrl);
  if (url.length > MAX_URL_LENGTH) {
    pushWarning(warnings, `${options.label}: URL exceeded ${MAX_URL_LENGTH} characters and was dropped.`);
    url = '';
  }
  if (url && hasControlCharacters(url)) {
    pushWarning(warnings, `${options.label}: URL contained control characters and was dropped.`);
    url = '';
  }

  const finding: Record<string, unknown> = {
    name: truncate(name, MAX_NAME_LENGTH, warnings, options.label, 'name'),
    severity,
    url,
    description: truncate((record.description || '').trim(), MAX_DESCRIPTION_LENGTH, warnings, options.label, 'description'),
    type: truncate((record.type || 'external').trim() || 'external', 120, warnings, options.label, 'type'),
    importedFrom: {
      source: options.sourceName,
      format: options.format,
      index: options.index,
      importedAt: options.importedAt
    }
  };

  if (record.param) finding.param = truncate(record.param.trim(), 200, warnings, options.label, 'param');
  if (record.cweId) finding.cweId = truncate(record.cweId.trim(), 64, warnings, options.label, 'cwe');
  if (record.cveId) finding.cveId = truncate(record.cveId.trim(), 64, warnings, options.label, 'cve');
  if (record.evidence) {
    finding.evidence = truncate(record.evidence.trim(), MAX_EVIDENCE_LENGTH, warnings, options.label, 'evidence');
  }
  if (record.recommendation) {
    finding.recommendation = truncate(record.recommendation.trim(), MAX_EVIDENCE_LENGTH, warnings, options.label, 'recommendation');
  }

  return finding;
}

function parseJson(content: string): unknown[] {
  const parsed = JSON.parse(content) as unknown;
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object') {
    for (const key of ['findings', 'results', 'issues', 'vulnerabilities']) {
      const candidate = (parsed as Record<string, unknown>)[key];
      if (Array.isArray(candidate)) return candidate;
    }
  }
  throw new Error('JSON must be an array of findings or an object with a findings/results array.');
}

function parseJsonFindings(content: string, targetUrl: string, sourceName: string, importedAt: string, warnings: string[]): ParsedImport {
  const entries = parseJson(content);
  const findings: Record<string, unknown>[] = [];
  let skipped = 0;
  for (const entry of entries) {
    if (findings.length >= MAX_IMPORT_FINDINGS) {
      pushWarning(warnings, `Only the first ${MAX_IMPORT_FINDINGS} findings were imported.`);
      skipped += 1;
      continue;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      pushWarning(warnings, `Entry ${findings.length + skipped + 1}: skipped because it is not an object.`);
      skipped += 1;
      continue;
    }
    const finding = buildFinding(
      recordFromJsonEntry(entry as Record<string, unknown>),
      {
        label: `Entry ${findings.length + skipped + 1}`,
        targetUrl,
        sourceName,
        format: 'json',
        importedAt,
        index: findings.length + skipped
      },
      warnings
    );
    if (finding) findings.push(finding);
    else skipped += 1;
  }
  return { findings, total: entries.length, skipped, warnings };
}

function parseCsvFindings(content: string, targetUrl: string, sourceName: string, importedAt: string, warnings: string[]): ParsedImport {
  const rows = parseCsvRows(content).filter(row => row.some(cell => cell.trim() !== ''));
  if (rows.length === 0) {
    return { findings: [], total: 0, skipped: 0, warnings };
  }

  const headers = rows[0].map(header => normalizeKey(header));
  const mapping = headers.map(header => ALIAS_LOOKUP.get(header));
  if (!mapping.includes('name')) {
    throw new Error('CSV must include a name/title/finding column.');
  }

  const findings: Record<string, unknown>[] = [];
  let skipped = 0;
  const dataRows = rows.slice(1);
  for (let index = 0; index < dataRows.length; index += 1) {
    const label = `Row ${index + 2}`;
    if (findings.length >= MAX_IMPORT_FINDINGS) {
      pushWarning(warnings, `Only the first ${MAX_IMPORT_FINDINGS} findings were imported.`);
      skipped += dataRows.length - index;
      break;
    }
    const record: Partial<Record<ImportedField, string>> = {};
    const row = dataRows[index];
    for (let column = 0; column < mapping.length; column += 1) {
      const field = mapping[column];
      if (!field) continue;
      const value = toText(row[column]);
      if (value !== undefined && value !== '') record[field] = value;
    }
    const finding = buildFinding(
      record,
      { label, targetUrl, sourceName, format: 'csv', importedAt, index: index + 1 },
      warnings
    );
    if (finding) findings.push(finding);
    else skipped += 1;
  }

  return { findings, total: dataRows.length, skipped, warnings };
}

export function parseExternalFindings(input: {
  content: string;
  format: ImportFormat;
  targetUrl: string;
  sourceName: string;
  importedAt: string;
}): ParsedImport {
  if (typeof input.content !== 'string' || input.content.trim() === '') {
    throw new Error('Import content is empty.');
  }
  if (Buffer.byteLength(input.content, 'utf8') > MAX_IMPORT_BYTES) {
    throw new Error(`Import content exceeds the ${Math.round(MAX_IMPORT_BYTES / 1024 / 1024)} MB limit.`);
  }
  const warnings: string[] = [];
  const parsed = input.format === 'json'
    ? parseJsonFindings(input.content, input.targetUrl, input.sourceName, input.importedAt, warnings)
    : parseCsvFindings(input.content, input.targetUrl, input.sourceName, input.importedAt, warnings);
  if (parsed.findings.length === 0) {
    const detail = warnings.length > 0 ? ` ${warnings[0]}` : '';
    throw new Error(`No valid findings could be imported.${detail}`);
  }
  return parsed;
}

interface ImportDependencies {
  getScan(scanId: string): { target: string } | null;
  insertFindings(scanId: string, scanner: string, findings: Record<string, unknown>[]): {
    insertedFindings: Record<string, unknown>[];
    observationCount: number;
    duplicateCount: number;
  };
  now(): number;
}

function defaultDependencies(): ImportDependencies {
  return {
    getScan: scanId => {
      const scan = dbService.getScanById(scanId) as Record<string, unknown> | null;
      return scan ? { target: String(scan.target || '') } : null;
    },
    insertFindings: (scanId, scanner, findings) => dbService.insertFindings(scanId, scanner, findings),
    now: () => Date.now()
  };
}

export class FindingsImportService {
  private readonly deps: ImportDependencies;

  constructor(deps: Partial<ImportDependencies> = {}) {
    this.deps = { ...defaultDependencies(), ...deps };
  }

  import(input: FindingsImportInput): FindingsImportResult {
    if (input.format !== 'json' && input.format !== 'csv') {
      throw new Error("Import format must be 'json' or 'csv'.");
    }
    const scan = this.deps.getScan(input.scanId);
    if (!scan) throw new Error('Scan not found.');

    const sourceName = (input.sourceName || 'external').trim().slice(0, 120) || 'external';
    const importedAt = new Date(this.deps.now()).toISOString();
    const parsed = parseExternalFindings({
      content: input.content,
      format: input.format,
      targetUrl: scan.target,
      sourceName,
      importedAt
    });

    const result = this.deps.insertFindings(input.scanId, 'import', parsed.findings);
    return {
      total: parsed.total,
      inserted: result.insertedFindings.length,
      duplicates: result.duplicateCount,
      observations: result.observationCount,
      skipped: parsed.skipped,
      warnings: parsed.warnings
    };
  }
}

export const findingsImportService = new FindingsImportService();
