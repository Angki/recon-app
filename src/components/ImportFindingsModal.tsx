import { useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileJson, FileSpreadsheet, Loader2, Upload } from 'lucide-react';
import { Modal } from './ui/Modal';

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

type ImportFormat = 'json' | 'csv';

export interface ImportFindingsScan {
  scanId: string;
  target: string;
}

interface ImportResult {
  total: number;
  inserted: number;
  duplicates: number;
  observations: number;
  skipped: number;
  warnings: string[];
}

interface ImportFindingsModalProps {
  isOpen: boolean;
  scan: ImportFindingsScan;
  onClose: () => void;
  onImported?: (result: ImportResult) => void;
}

function detectFormat(text: string): ImportFormat {
  const trimmed = text.trimStart();
  return trimmed.startsWith('[') || trimmed.startsWith('{') ? 'json' : 'csv';
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function ImportFindingsModal({ isOpen, scan, onClose, onImported }: ImportFindingsModalProps) {
  const [format, setFormat] = useState<ImportFormat>('json');
  const [sourceName, setSourceName] = useState('external');
  const [content, setContent] = useState('');
  const [fileLabel, setFileLabel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setFormat('json');
    setSourceName('external');
    setContent('');
    setFileLabel(null);
    setBusy(false);
    setError(null);
    setResult(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleClose = () => {
    reset();
    onClose();
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    setResult(null);
    if (file.size > MAX_IMPORT_BYTES) {
      setError(`File is ${formatBytes(file.size)}; the import limit is 5 MB.`);
      return;
    }
    const extension = file.name.toLowerCase().split('.').pop();
    const detected = extension === 'json' ? 'json' : extension === 'csv' ? 'csv' : null;
    try {
      const text = await file.text();
      setContent(text);
      setFileLabel(`${file.name} (${formatBytes(file.size)})`);
      setFormat(detected ?? detectFormat(text));
      setSourceName(current => (current === 'external' || current.trim() === '' ? file.name : current));
    } catch {
      setError('The selected file could not be read.');
    }
  };

  const handleSubmit = async () => {
    if (!window.api?.importFindings) {
      setError('Findings import is unavailable in this build.');
      return;
    }
    if (content.trim() === '') {
      setError('Paste finding data or choose a JSON/CSV file first.');
      return;
    }
    if (new Blob([content]).size > MAX_IMPORT_BYTES) {
      setError('Import content exceeds the 5 MB limit.');
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const outcome = await window.api.importFindings({
        scanId: scan.scanId,
        format,
        content,
        sourceName: sourceName.trim() || 'external',
      });
      setResult(outcome);
      onImported?.(outcome);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : String(submitError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      labelledBy="import-findings-title"
      panelClassName="theme-card border border-[var(--border-glow)] rounded-2xl p-6 max-w-2xl w-full shadow-2xl"
    >
      <div className="flex items-center gap-3">
        <div className="p-2.5 rounded-xl bg-[var(--accent-primary)]/10 border border-[var(--border-glow)]">
          <Upload className="w-5 h-5 text-[var(--accent-primary)]" />
        </div>
        <div className="min-w-0">
          <h2 id="import-findings-title" className="text-base font-bold text-[var(--text-primary)]">
            Import external findings
          </h2>
          <p className="text-xs text-[var(--text-secondary)] truncate">
            {scan.target} <span className="font-mono text-[var(--text-muted)]">· {scan.scanId}</span>
          </p>
        </div>
      </div>

      <div className="mt-4 space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <span className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-1.5">Format</span>
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[var(--bg-app)] border border-[var(--border-card)]">
              <button
                type="button"
                onClick={() => setFormat('json')}
                aria-pressed={format === 'json'}
                className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  format === 'json'
                    ? 'bg-[var(--accent-primary)]/15 text-[var(--accent-primary)] border border-[var(--border-glow)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-transparent'
                }`}
              >
                <FileJson className="w-3.5 h-3.5" />
                JSON
              </button>
              <button
                type="button"
                onClick={() => setFormat('csv')}
                aria-pressed={format === 'csv'}
                className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  format === 'csv'
                    ? 'bg-[var(--accent-primary)]/15 text-[var(--accent-primary)] border border-[var(--border-glow)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-transparent'
                }`}
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                CSV
              </button>
            </div>
          </div>
          <div>
            <label htmlFor="import-source" className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] mb-1.5">
              Source label
            </label>
            <input
              id="import-source"
              type="text"
              value={sourceName}
              onChange={event => setSourceName(event.target.value)}
              maxLength={120}
              placeholder="e.g. acunetix-export"
              className="w-full bg-[var(--bg-card)] border border-[var(--border-card)] rounded-xl px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-primary)] placeholder-[var(--text-muted)]"
            />
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">Findings data</span>
            <span className="text-[11px] text-[var(--text-muted)]">Max 5 MB · 5,000 findings</span>
          </div>
          <textarea
            value={content}
            onChange={event => {
              setContent(event.target.value);
              setFileLabel(null);
              setResult(null);
              setError(null);
            }}
            rows={10}
            spellCheck={false}
            placeholder={format === 'json'
              ? '[{ "name": "SQL Injection", "severity": "high", "url": "/login", "description": "..." }]'
              : 'name,severity,url,description\nSQL Injection,high,/login,...'}
            className="w-full bg-[var(--bg-app)] border border-[var(--border-card)] rounded-xl px-3 py-2 text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-primary)] placeholder-[var(--text-muted)] resize-y"
          />
          <div className="flex items-center justify-between gap-3 mt-2">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/5 border border-[var(--border-card)] rounded-xl transition-all cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                Choose file
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,.csv,application/json,text/csv"
                className="hidden"
                onChange={event => void handleFile(event.target.files?.[0])}
              />
              <span className="text-[11px] text-[var(--text-muted)] truncate">
                {fileLabel ?? 'or paste JSON/CSV content above'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setContent('');
                setFileLabel(null);
                setResult(null);
                setError(null);
                if (fileInputRef.current) fileInputRef.current.value = '';
              }}
              className="text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer shrink-0"
            >
              Clear
            </button>
          </div>
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-300">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {result && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-3 text-xs text-emerald-200 space-y-2">
            <div className="flex items-center gap-2 font-semibold">
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              Import finished
            </div>
            <div className="grid grid-cols-4 gap-2">
              {[
                { label: 'Inserted', value: result.inserted },
                { label: 'Duplicates', value: result.duplicates },
                { label: 'Observations', value: result.observations },
                { label: 'Skipped', value: result.skipped },
              ].map(metric => (
                <div key={metric.label} className="rounded-lg bg-black/20 border border-emerald-500/20 px-2 py-1.5 text-center">
                  <div className="text-sm font-bold font-mono text-emerald-300">{metric.value}</div>
                  <div className="text-[10px] uppercase tracking-wider text-emerald-400/70">{metric.label}</div>
                </div>
              ))}
            </div>
            {result.warnings.length > 0 && (
              <details className="rounded-lg bg-black/20 border border-emerald-500/20 px-2.5 py-2">
                <summary className="cursor-pointer text-[11px] font-semibold text-amber-300">
                  {result.warnings.length} warning{result.warnings.length === 1 ? '' : 's'}
                </summary>
                <ul className="mt-1.5 space-y-1 list-disc list-inside text-[11px] text-[var(--text-secondary)] max-h-32 overflow-y-auto">
                  {result.warnings.map((warning, index) => (
                    <li key={index}>{warning}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center justify-end gap-3 pt-5">
        <button
          type="button"
          onClick={handleClose}
          disabled={busy}
          className="px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/5 border border-[var(--border-card)] rounded-xl transition-all cursor-pointer disabled:opacity-50"
        >
          {result ? 'Close' : 'Cancel'}
        </button>
        <button
          type="button"
          onClick={() => void handleSubmit()}
          disabled={busy || content.trim() === ''}
          className="px-4 py-2 text-xs font-semibold text-white bg-[var(--accent-primary)] hover:opacity-90 rounded-xl transition-all shadow-lg shadow-black/20 cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
          <span>{busy ? 'Importing...' : 'Import findings'}</span>
        </button>
      </div>
    </Modal>
  );
}
