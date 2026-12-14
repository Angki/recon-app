import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileText, FolderOpen, RefreshCw, Trash2, Upload } from 'lucide-react';
import type { WordlistListResult } from '../types/global';

interface WordlistManagerProps {
  activePath: string;
  onActivePathChange: (path: string) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default function WordlistManager({ activePath, onActivePathChange }: WordlistManagerProps) {
  const [result, setResult] = useState<WordlistListResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const applyResult = (next: WordlistListResult) => {
    setResult(next);
    onActivePathChange(next.activePath || '');
  };

  const load = useCallback(async () => {
    if (!window.api?.getWordlists) return;
    try {
      const next = await window.api.getWordlists();
      setResult(next);
      onActivePathChange(next.activePath || '');
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    }
  }, [onActivePathChange]);

  useEffect(() => {
    queueMicrotask(() => { void load(); });
  }, [load]);

  const runAction = async (
    action: () => Promise<WordlistListResult>,
    successMessage: (next: WordlistListResult) => string
  ) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setConfirmDelete(null);
    try {
      const next = await action();
      applyResult(next);
      setNotice(successMessage(next));
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : String(actionError));
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    if (!window.api?.importWordlist || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await window.api.importWordlist();
      if (response.canceled) {
        setNotice('Import canceled.');
        return;
      }
      applyResult(response);
      setNotice(`Imported ${response.imported.name} (${response.imported.entries} entries).`);
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : String(importError));
    } finally {
      setBusy(false);
    }
  };

  const activeManaged = result?.wordlists.find(list => list.active) ?? null;
  const externalActive = Boolean(activePath) && Boolean(result) && !activeManaged;

  return (
    <div className="mt-4 rounded-xl border border-[var(--border-card)] bg-[var(--bg-app)] overflow-hidden">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-3.5 py-3 border-b border-[var(--border-card)]">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
            <FileText className="w-3.5 h-3.5 text-emerald-400" />
            Managed Wordlists
          </div>
          <div className="text-[10px] font-mono text-[var(--text-muted)] truncate mt-0.5" title={result?.directory}>
            {result?.directory || 'Loading wordlist directory...'}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleImport}
            disabled={busy}
            className="px-3 py-1.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/25 text-[11px] font-mono font-medium flex items-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
          >
            <Upload className="w-3 h-3" />
            Import
          </button>
          <button
            type="button"
            onClick={() => { if (window.api?.openWordlistsFolder) void window.api.openWordlistsFolder(); }}
            className="px-3 py-1.5 rounded-lg bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] border border-[var(--border-card)] text-[11px] font-mono font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <FolderOpen className="w-3 h-3" />
            Folder
          </button>
          <button
            type="button"
            onClick={() => { void load(); }}
            disabled={busy}
            className="p-1.5 rounded-lg bg-[var(--bg-card)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] border border-[var(--border-card)] transition-colors disabled:opacity-50 cursor-pointer"
            aria-label="Refresh wordlists"
          >
            <RefreshCw className={`w-3 h-3 ${busy ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error && (
        <div className="m-3 p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/20 text-rose-400 text-[11px] flex items-start gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}
      {notice && !error && (
        <div className="m-3 p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-[11px] flex items-start gap-2">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{notice}</span>
        </div>
      )}

      {externalActive && (
        <div className="mx-3 mt-3 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-400 text-[11px]">
          Using an external wordlist path. Select a managed list below to switch, or keep the custom path in the field above.
        </div>
      )}

      <div className="divide-y divide-[var(--border-card)]">
        {result?.wordlists.length === 0 && (
          <div className="px-3.5 py-4 text-[11px] text-[var(--text-muted)]">No wordlists found. Import a UTF-8 list to get started.</div>
        )}
        {result?.wordlists.map(wordlist => (
          <div key={wordlist.name} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3.5 py-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-medium text-[var(--text-primary)] truncate">{wordlist.name}</span>
                {wordlist.builtin && (
                  <span className="text-[9px] font-mono px-1.5 py-0.5 rounded-full bg-slate-500/10 text-slate-400 border border-slate-500/25">BUNDLED</span>
                )}
                {wordlist.active && (
                  <span className="text-[9px] font-mono px-1.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/25">ACTIVE</span>
                )}
                {!wordlist.usable && (
                  <span className="text-[9px] font-mono px-1.5 py-0.5 rounded-full bg-rose-500/10 text-rose-400 border border-rose-500/25">UNUSABLE</span>
                )}
              </div>
              <div className="text-[10px] font-mono text-[var(--text-muted)] mt-0.5">
                {wordlist.entries.toLocaleString()} entries · {formatBytes(wordlist.bytes)}
                {wordlist.problem ? ` · ${wordlist.problem}` : ''}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => runAction(
                  () => window.api.setActiveWordlist(wordlist.name),
                  next => `${next.wordlists.find(list => list.active)?.name || wordlist.name} is now the active wordlist.`
                )}
                disabled={busy || wordlist.active || !wordlist.usable}
                className="px-2.5 py-1 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/25 text-[10px] font-mono font-medium transition-colors disabled:opacity-40 cursor-pointer"
              >
                Use
              </button>
              <button
                type="button"
                onClick={() => {
                  if (confirmDelete !== wordlist.name) {
                    setConfirmDelete(wordlist.name);
                    return;
                  }
                  void runAction(
                    () => window.api.deleteWordlist(wordlist.name),
                    () => `Deleted ${wordlist.name}.`
                  );
                }}
                disabled={busy || wordlist.active || wordlist.builtin}
                className={`px-2.5 py-1 rounded-lg text-[10px] font-mono font-medium border transition-colors disabled:opacity-40 cursor-pointer ${
                  confirmDelete === wordlist.name
                    ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                    : 'bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 border-rose-500/25'
                }`}
              >
                <Trash2 className="w-3 h-3 inline-block mr-1" />
                {confirmDelete === wordlist.name ? 'Confirm' : 'Delete'}
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="px-3.5 py-2 border-t border-[var(--border-card)] text-[10px] text-[var(--text-muted)]">
        Accepted: UTF-8 text, at least 8 non-comment entries, up to 20 MB. Comment lines starting with # are ignored.
      </div>
    </div>
  );
}
