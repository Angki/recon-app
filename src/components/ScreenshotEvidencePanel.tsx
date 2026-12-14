import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Camera, ChevronDown, ChevronUp, Eye, Loader2, RefreshCw, X } from 'lucide-react';
import type { ScreenshotEvidenceRecord } from '../types/global';

interface ScreenshotEvidencePanelProps {
  scanId: string;
}

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default function ScreenshotEvidencePanel({ scanId }: ScreenshotEvidencePanelProps) {
  const [records, setRecords] = useState<ScreenshotEvidenceRecord[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ url: string; dataUrl: string } | null>(null);

  const load = useCallback(async () => {
    if (!scanId || !window.api?.getScreenshots) return;
    try {
      setRecords(await window.api.getScreenshots(scanId));
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    }
  }, [scanId]);

  useEffect(() => {
    queueMicrotask(() => { void load(); });
  }, [load]);

  useEffect(() => {
    const unsubscribe = window.api?.onScanScreenshots?.((_event, data) => {
      if (data.scanId === scanId) setRecords(data.summary.records);
    });
    return () => unsubscribe?.();
  }, [scanId]);

  const handleCapture = async () => {
    if (!window.api?.captureScreenshots || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const summary = await window.api.captureScreenshots(scanId);
      setRecords(summary.records);
      if (summary.reason) setNotice(summary.reason);
      else setNotice(`${summary.captured} captured, ${summary.failed} failed, ${summary.skipped} skipped (limit reached).`);
    } catch (captureError) {
      setError(captureError instanceof Error ? captureError.message : String(captureError));
    } finally {
      setBusy(false);
    }
  };

  const handlePreview = async (record: ScreenshotEvidenceRecord) => {
    if (!window.api?.getScreenshotData) return;
    setError(null);
    try {
      const result = await window.api.getScreenshotData(scanId, record.id);
      setPreview({ url: record.url, dataUrl: result.dataUrl });
    } catch (previewError) {
      setError(previewError instanceof Error ? previewError.message : String(previewError));
    }
  };

  const captured = records.filter(record => record.status === 'CAPTURED' && record.exists).length;
  const failed = records.filter(record => record.status === 'FAILED').length;

  return (
    <div className="theme-card mx-3 mt-3 rounded-xl border border-[var(--border-card)] bg-[var(--bg-card)] shrink-0">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          onClick={() => setExpanded(value => !value)}
          aria-expanded={expanded}
          className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)] cursor-pointer"
        >
          <Camera className="w-3.5 h-3.5 text-cyan-400" />
          <span>Screenshot Evidence</span>
          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-[var(--border-card)] text-[var(--text-muted)]">
            {captured} captured{failed > 0 ? ` · ${failed} failed` : ''}
          </span>
          {expanded ? <ChevronUp className="w-3.5 h-3.5 text-[var(--text-muted)]" /> : <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />}
        </button>
        <button
          type="button"
          onClick={() => void handleCapture()}
          disabled={busy}
          className="px-2.5 py-1 rounded-lg bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-400 border border-cyan-500/25 text-[10px] font-mono font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
          title="Capture in-scope pages now (opt-in; loads GET URLs without authentication)"
        >
          {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
          <span>{busy ? 'Capturing...' : 'Capture now'}</span>
        </button>
      </div>

      {expanded && (
        <div className="px-3 pb-3 space-y-2">
          <p className="text-[10px] text-[var(--text-muted)] leading-relaxed">
            Opt-in captures of the target and in-scope GET endpoints. Screenshots are unauthenticated and stored as scan artifacts subject to retention.
          </p>

          {error && (
            <div className="p-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-300 flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
          {notice && <div className="p-2 rounded-lg bg-[var(--bg-app)] border border-[var(--border-card)] text-[11px] text-[var(--text-secondary)]">{notice}</div>}

          {records.length === 0 ? (
            <p className="text-[11px] text-[var(--text-muted)]">
              No screenshots recorded for this scan. Enable automatic capture in Settings, or use Capture now.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-56 overflow-y-auto pr-1">
              {records.map(record => (
                <div key={record.id} className="rounded-lg border border-[var(--border-card)] bg-[var(--bg-app)] p-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-[9px] font-mono font-bold px-1.5 py-0.5 rounded border ${
                      record.status === 'CAPTURED'
                        ? 'text-emerald-400 border-emerald-500/30 bg-emerald-500/10'
                        : 'text-rose-400 border-rose-500/30 bg-rose-500/10'
                    }`}>
                      {record.status}
                    </span>
                    <span className="text-[9px] font-mono text-[var(--text-muted)]">
                      {record.width && record.height ? `${record.width}×${record.height}` : ''}{record.bytes ? ` · ${formatBytes(record.bytes)}` : ''}
                    </span>
                  </div>
                  <p className="text-[10px] font-mono text-[var(--text-secondary)] break-all line-clamp-2" title={record.url}>{record.url}</p>
                  {record.status === 'CAPTURED' && record.exists ? (
                    <button
                      type="button"
                      onClick={() => void handlePreview(record)}
                      className="text-[10px] font-mono text-cyan-400 hover:text-cyan-300 flex items-center gap-1 cursor-pointer"
                    >
                      <Eye className="w-3 h-3" /> View screenshot
                    </button>
                  ) : (
                    <p className="text-[10px] text-rose-300/80 break-words">{record.reason || 'Image file is no longer available (retention may have pruned it).'}</p>
                  )}
                  {record.capturedAt && <p className="text-[9px] font-mono text-[var(--text-muted)]">{new Date(record.capturedAt).toLocaleString()}</p>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6" role="dialog" aria-modal="true" aria-label="Screenshot preview">
          <div className="max-w-5xl w-full max-h-full overflow-auto rounded-2xl border border-[var(--border-card)] bg-[var(--bg-card)] p-3 space-y-2">
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs font-mono text-[var(--text-secondary)] break-all">{preview.url}</p>
              <button type="button" onClick={() => setPreview(null)} aria-label="Close screenshot preview" className="p-1 rounded-lg hover:bg-white/10 cursor-pointer">
                <X className="w-4 h-4 text-[var(--text-primary)]" />
              </button>
            </div>
            <img src={preview.dataUrl} alt={`Screenshot of ${preview.url}`} className="w-full rounded-lg border border-[var(--border-card)]" />
          </div>
        </div>
      )}
    </div>
  );
}
