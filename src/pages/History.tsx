import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { History as HistoryIcon, Search, FolderOpen, ShieldCheck, Play, Download, Trash2, AlertTriangle, GitCompare, ChevronLeft, ChevronRight, RotateCcw, Upload } from 'lucide-react';
import { format } from 'date-fns';
import { useScanStore } from '../stores/useScanStore';
import { ExportReportModal } from '../components/ExportReportModal';
import { BaselineCompareModal } from '../components/BaselineCompareModal';
import { ImportFindingsModal } from '../components/ImportFindingsModal';

type HistoryScan = {
  scanId: string;
  target: string;
  domain?: string;
  status: string;
  startTime: string;
};

const PAGE_SIZE = 25;

export default function HistoryPage() {
  const [history, setHistory] = useState<HistoryScan[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [exportModalScan, setExportModalScan] = useState<HistoryScan | null>(null);
  const [compareScan, setCompareScan] = useState<HistoryScan | null>(null);
  const [compareCandidates, setCompareCandidates] = useState<HistoryScan[]>([]);
  const [showConfirmClearAll, setShowConfirmClearAll] = useState(false);
  const [confirmDeleteScan, setConfirmDeleteScan] = useState<HistoryScan | null>(null);
  const [retryModal, setRetryModal] = useState<{ scan: HistoryScan; engines: Array<{ tool: string; status: string }> } | null>(null);
  const [retryBusy, setRetryBusy] = useState(false);
  const [actionNotice, setActionNotice] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);
  const [importScan, setImportScan] = useState<HistoryScan | null>(null);
  const navigate = useNavigate();
  const { setTargetUrl, setSelectedTools, setScanId, setStatus, setWorkspaceTab } = useScanStore();

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchTerm.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  const loadHistory = useCallback(async () => {
    if (!window.api?.getHistoryPage) return;
    setLoading(true);
    try {
      const result = await window.api.getHistoryPage({ page, limit: PAGE_SIZE, search: debouncedSearch });
      setHistory(result.scans as HistoryScan[]);
      setTotal(result.total);
      setTotalPages(result.totalPages);
      if (result.scans.length === 0 && result.total > 0 && page > 1) {
        setPage(Math.max(1, page - 1));
      }
    } finally {
      setLoading(false);
    }
  }, [page, debouncedSearch]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const handleOpenFolder = (scanId: string) => {
    if (window.api) {
      window.api.openReportFolder(scanId);
    }
  };

  const handleDeleteScan = async (scan: HistoryScan) => {
    if (window.api) {
      await window.api.deleteScan(scan.scanId);
      setConfirmDeleteScan(null);
      if (history.length === 1 && page > 1) {
        setPage(page - 1);
      } else {
        await loadHistory();
      }
    }
  };

  const handleClearAll = async () => {
    if (window.api) {
      await window.api.clearAllScans();
      setHistory([]);
      setTotal(0);
      setTotalPages(1);
      setPage(1);
      setShowConfirmClearAll(false);
    }
  };

  const handleReScan = (target: string) => {
    setTargetUrl(target);
    navigate('/');
  };

  const handlePrepareRetry = async (scan: HistoryScan) => {
    if (!window.api?.getScanRetryPlan) return;
    setRetryBusy(true);
    setActionNotice(null);
    try {
      const plan = await window.api.getScanRetryPlan(scan.scanId);
      const engines = plan.engines.filter(engine => engine.status !== 'COMPLETED');
      setRetryModal({ scan, engines });
    } catch (error) {
      setActionNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setRetryBusy(false);
    }
  };

  const handleRetryIncomplete = async () => {
    if (!retryModal) return;
    setRetryBusy(true);
    setActionNotice(null);
    try {
      const result = await window.api.retryScan(retryModal.scan.scanId);
      if (!result.success || !result.scanId) {
        throw new Error(result.error || 'The retry scan could not be started.');
      }
      const tools = retryModal.engines.map(engine => engine.tool);
      setTargetUrl(retryModal.scan.target);
      setSelectedTools(tools);
      setScanId(result.scanId);
      setStatus('RUNNING');
      setWorkspaceTab('live');
      setRetryModal(null);
      navigate('/');
    } catch (error) {
      setActionNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setRetryBusy(false);
    }
  };

  const handleCompare = async (scan: HistoryScan) => {
    setCompareScan(scan);
    setCompareCandidates([scan]);
    if (!window.api?.getBaselineCandidates) return;
    try {
      const candidates = await window.api.getBaselineCandidates(scan.scanId) as HistoryScan[];
      setCompareCandidates([scan, ...candidates]);
    } catch {
      // The modal still renders with a clear "no baseline" state.
    }
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'COMPLETED':
        return 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30';
      case 'FAILED':
        return 'bg-red-500/10 text-red-400 border border-red-500/30';
      case 'STOPPED':
        return 'bg-black/20 text-[var(--text-muted)] border border-[var(--border-card)]';
      case 'RUNNING':
        return 'bg-amber-500/10 text-amber-400 border border-amber-500/30 animate-pulse';
      default:
        return 'bg-black/20 text-[var(--text-muted)] border border-[var(--border-card)]';
    }
  };

  return (
    <div className="flex flex-col h-full space-y-6 max-w-5xl mx-auto pb-10">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-[var(--accent-primary)]/10 border border-[var(--border-glow)]">
            <HistoryIcon className="w-5 h-5 text-[var(--accent-primary)]" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-[var(--text-primary)]">
              Assessment History
            </h1>
            <p className="text-xs text-[var(--text-secondary)]">Historical audit logs, targets, and generated report artifacts.</p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {total > 0 && (
            <button
              onClick={() => setShowConfirmClearAll(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-red-400 hover:text-red-300 hover:bg-red-500/10 border border-red-500/30 rounded-xl transition-all cursor-pointer shadow-sm"
              title="Delete all scan results and generated artifacts"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear All Results</span>
            </button>
          )}

          <div className="relative">
            <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input 
              type="text" 
              placeholder="Search scans by URL or ID..."
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="bg-[var(--bg-card)] border border-[var(--border-card)] rounded-xl pl-10 pr-4 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-primary)] w-72 placeholder-[var(--text-muted)] transition-all shadow-inner"
            />
          </div>
        </div>
      </div>

      {actionNotice && (
        <div className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs ${
          actionNotice.kind === 'ok'
            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
            : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
        }`}>
          <span>{actionNotice.text}</span>
          <button
            onClick={() => setActionNotice(null)}
            className="text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="theme-card rounded-2xl overflow-hidden shadow-sm flex-1 flex flex-col">
        <div className="overflow-y-auto flex-1">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-[var(--bg-surface)] text-[var(--text-muted)] font-mono uppercase tracking-wider border-b border-[var(--border-card)] sticky top-0">
              <tr>
                <th className="px-6 py-3.5 font-semibold">Target & Domain</th>
                <th className="px-6 py-3.5 font-semibold">Timestamp</th>
                <th className="px-6 py-3.5 font-semibold">Status</th>
                <th className="px-6 py-3.5 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-card)]/50">
              {history.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-6 py-12 text-center text-[var(--text-muted)]">
                    <ShieldCheck className="w-8 h-8 mx-auto mb-2 opacity-40 text-[var(--text-muted)]" />
                    <p className="font-medium">{loading ? 'Loading scan history...' : total === 0 && !debouncedSearch ? 'No scan history recorded yet' : 'No scans match your search query'}</p>
                  </td>
                </tr>
              ) : (
                history.map((scan) => (
                  <tr key={scan.scanId} className="hover:bg-white/[0.02] transition-colors">
                    <td className="px-6 py-3.5">
                      <div className="font-semibold text-[var(--text-primary)] text-sm">{scan.target}</div>
                      <div className="text-[11px] font-mono text-[var(--text-muted)]">{scan.scanId}</div>
                    </td>
                    <td className="px-6 py-3.5 font-mono text-[var(--text-secondary)]">
                      {scan.startTime ? format(new Date(scan.startTime), 'MMM d, yyyy HH:mm:ss') : '-'}
                    </td>
                    <td className="px-6 py-3.5">
                      <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-mono uppercase font-bold ${getStatusBadge(scan.status)}`}>
                        {scan.status}
                      </span>
                    </td>
                    <td className="px-6 py-3.5 text-right">
                      <div className="inline-flex items-center gap-1.5 justify-end">
                        {scan.status !== 'RUNNING' && (
                          <button
                            onClick={() => handlePrepareRetry(scan)}
                            disabled={retryBusy}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-amber-300 hover:bg-amber-500/10 border border-amber-500/30 rounded-lg transition-all cursor-pointer disabled:opacity-50"
                            title="Retry only the engines that failed, were skipped, or produced partial coverage"
                          >
                            <RotateCcw className={`w-3 h-3 ${retryBusy ? 'animate-spin' : ''}`} />
                            <span>Retry Gaps</span>
                          </button>
                        )}

                        <button
                          onClick={() => handleCompare(scan)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-sky-300 hover:bg-sky-500/10 border border-sky-500/30 rounded-lg transition-all cursor-pointer"
                          title="Compare this scan against a completed scan of the same target"
                        >
                          <GitCompare className="w-3 h-3" />
                          <span>Diff</span>
                        </button>

                        <button
                          onClick={() => handleReScan(scan.target)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-emerald-400 hover:bg-emerald-500/10 border border-emerald-500/30 rounded-lg transition-all cursor-pointer"
                          title="Re-scan this target on Dashboard"
                        >
                          <Play className="w-3 h-3 fill-emerald-400" />
                          <span>Re-Scan</span>
                        </button>

                        <button
                          onClick={() => setExportModalScan(scan)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-[var(--accent-primary)] hover:bg-[var(--accent-primary)]/10 border border-[var(--border-glow)] rounded-lg transition-all cursor-pointer"
                          title="Export Report"
                        >
                          <Download className="w-3 h-3" />
                          <span>Report</span>
                        </button>

                        {scan.status !== 'RUNNING' && (
                          <button
                            onClick={() => setImportScan(scan)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-violet-300 hover:bg-violet-500/10 border border-violet-500/30 rounded-lg transition-all cursor-pointer"
                            title="Import findings from an external scanner export (JSON/CSV)"
                          >
                            <Upload className="w-3 h-3" />
                            <span>Import</span>
                          </button>
                        )}

                        <button 
                          onClick={() => handleOpenFolder(scan.scanId)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/5 border border-[var(--border-card)] rounded-lg transition-all cursor-pointer"
                          title="Open Report Folder"
                        >
                          <FolderOpen className="w-3 h-3 text-[var(--text-muted)]" />
                          <span>Folder</span>
                        </button>

                        <button 
                          onClick={() => setConfirmDeleteScan(scan)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-red-400/80 hover:text-red-300 hover:bg-red-500/10 border border-red-500/20 rounded-lg transition-all cursor-pointer"
                          title="Delete this scan"
                        >
                          <Trash2 className="w-3 h-3 text-red-400" />
                          <span>Delete</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between px-6 py-3 border-t border-[var(--border-card)] bg-[var(--bg-surface)]">
          <span className="text-[11px] font-mono text-[var(--text-muted)]">
            {total === 0
              ? '0 results'
              : `${(page - 1) * PAGE_SIZE + 1}–${Math.min(page * PAGE_SIZE, total)} of ${total} scan${total === 1 ? '' : 's'}`}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage(p => Math.max(1, p - 1))}
              disabled={page <= 1 || loading}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/5 border border-[var(--border-card)] rounded-lg transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Previous</span>
            </button>
            <span className="text-[11px] font-mono text-[var(--text-muted)] min-w-[70px] text-center">
              {page} / {totalPages}
            </span>
            <button
              onClick={() => setPage(p => Math.min(totalPages, p + 1))}
              disabled={page >= totalPages || loading}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/5 border border-[var(--border-card)] rounded-lg transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Export Report Modal */}
      {exportModalScan && (
        <ExportReportModal
          isOpen={!!exportModalScan}
          onClose={() => setExportModalScan(null)}
          scanId={exportModalScan.scanId}
          targetUrl={exportModalScan.target}
        />
      )}

      {/* External Findings Import Modal */}
      {importScan && (
        <ImportFindingsModal
          key={`import-${importScan.scanId}`}
          isOpen
          scan={importScan}
          onClose={() => setImportScan(null)}
          onImported={result => {
            setActionNotice({
              kind: 'ok',
              text: `Imported ${result.inserted} finding${result.inserted === 1 ? '' : 's'} into ${importScan.scanId}: ${result.duplicates} duplicate${result.duplicates === 1 ? '' : 's'}, ${result.observations} observation${result.observations === 1 ? '' : 's'}, ${result.skipped} skipped.`
            });
          }}
        />
      )}

      {/* Baseline Differential Modal */}
      {compareScan && (
        <BaselineCompareModal
          key={compareScan.scanId}
          isOpen
          currentScan={compareScan}
          scans={compareCandidates}
          onClose={() => setCompareScan(null)}
        />
      )}

      {/* Retry Incomplete Engines Modal */}
      {retryModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
          <div className="theme-card border border-amber-500/30 rounded-2xl p-6 max-w-lg w-full shadow-2xl space-y-4">
            <div className="flex items-center gap-3 text-amber-300">
              <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30">
                <RotateCcw className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-base font-bold text-[var(--text-primary)]">Retry incomplete engines?</h3>
                <p className="text-xs text-amber-300/80">New scan · provenance linked to {retryModal.scan.scanId}</p>
              </div>
            </div>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              Only engines without fully completed coverage will run against <strong className="text-[var(--text-primary)]">{retryModal.scan.target}</strong>.
              Findings are written to a new scan record with <span className="font-mono">retryOf</span> metadata; the original scan remains untouched.
            </p>
            <div className="flex flex-wrap gap-1.5">
              {retryModal.engines.map(engine => (
                <span key={engine.tool} className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg text-[10px] font-mono border border-[var(--border-card)] bg-[var(--bg-app)]">
                  <span className="text-[var(--text-primary)]">{engine.tool}</span>
                  <span className="text-amber-400">{engine.status}</span>
                </span>
              ))}
            </div>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => setRetryModal(null)}
                disabled={retryBusy}
                className="px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/5 border border-[var(--border-card)] rounded-xl transition-all cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={handleRetryIncomplete}
                disabled={retryBusy}
                className="px-4 py-2 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-500 rounded-xl transition-all shadow-lg shadow-amber-600/30 cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <RotateCcw className={`w-3.5 h-3.5 ${retryBusy ? 'animate-spin' : ''}`} />
                <span>{retryBusy ? 'Starting...' : 'Start Retry Scan'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Delete Single Scan Modal */}
      {confirmDeleteScan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
          <div className="theme-card border border-red-500/30 rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-4">
            <div className="flex items-center gap-3 text-red-400">
              <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-base font-bold text-[var(--text-primary)]">Delete Assessment Scan?</h3>
                <p className="text-xs text-red-400/80">Permanent deletion</p>
              </div>
            </div>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              Are you sure you want to delete scan record <strong>{confirmDeleteScan.scanId}</strong> for target <strong className="text-[var(--text-primary)]">{confirmDeleteScan.target}</strong>? All associated findings and artifact files will be removed.
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => setConfirmDeleteScan(null)}
                className="px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/5 border border-[var(--border-card)] rounded-xl transition-all cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={() => handleDeleteScan(confirmDeleteScan)}
                className="px-4 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-500 rounded-xl transition-all shadow-lg shadow-red-600/30 cursor-pointer inline-flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete Scan</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Clear All Scans Modal */}
      {showConfirmClearAll && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
          <div className="theme-card border border-red-500/30 rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-4">
            <div className="flex items-center gap-3 text-red-400">
              <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-base font-bold text-[var(--text-primary)]">Clear All Assessment History?</h3>
                <p className="text-xs text-red-400/80">Destructive bulk operation</p>
              </div>
            </div>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              Are you sure you want to delete all scan records? This will permanently remove all findings, observation fingerprints, and generated report folders from your local disk.
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => setShowConfirmClearAll(false)}
                className="px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/5 border border-[var(--border-card)] rounded-xl transition-all cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleClearAll}
                className="px-4 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-500 rounded-xl transition-all shadow-lg shadow-red-600/30 cursor-pointer inline-flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Yes, Clear All Scans</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
