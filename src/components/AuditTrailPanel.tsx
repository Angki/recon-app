import { useCallback, useEffect, useState } from 'react';
import { ScrollText, RefreshCw } from 'lucide-react';
import type { AuditEventPublic } from '../types/global';

const OUTCOME_STYLES: Record<string, string> = {
  SUCCESS: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25',
  FAILURE: 'bg-red-500/10 text-red-400 border-red-500/25',
  DENIED: 'bg-amber-500/10 text-amber-400 border-amber-500/25'
};

function detailsPreview(details: Record<string, unknown> | null): string {
  if (!details) return '';
  try {
    const serialized = JSON.stringify(details);
    return serialized.length > 180 ? `${serialized.slice(0, 180)}…` : serialized;
  } catch {
    return '';
  }
}

export function AuditTrailPanel() {
  const [events, setEvents] = useState<AuditEventPublic[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [category, setCategory] = useState('');
  const [limit, setLimit] = useState(20);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const loadEvents = useCallback(async () => {
    if (!window.api?.getAuditEvents) return;
    setLoading(true);
    setError('');
    try {
      const result = await window.api.getAuditEvents({ page: 1, limit, category: category || undefined });
      setEvents(result.events);
      setTotal(result.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load audit events.');
    } finally {
      setLoading(false);
    }
  }, [limit, category]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  useEffect(() => {
    if (!window.api?.getAuditCategories) return;
    window.api.getAuditCategories().then(setCategories).catch(() => {});
  }, []);

  return (
    <section className="theme-card p-5 rounded-2xl relative overflow-hidden">
      <div className="absolute top-0 left-0 w-1 h-full bg-slate-400"></div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
            <ScrollText className="w-4 h-4 text-slate-300" />
            Audit Trail
          </h2>
          <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
            Local accountability log for scans, exports, tool changes, backups, auth profiles, and settings.
            Secrets and sensitive values are redacted before storage.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={category}
            onChange={event => { setCategory(event.target.value); setLimit(20); }}
            className="bg-[var(--bg-app)] border border-[var(--border-card)] rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-primary)]"
            aria-label="Filter audit category"
          >
            <option value="">All categories</option>
            {categories.map(entry => <option key={entry} value={entry}>{entry}</option>)}
          </select>
          <button
            type="button"
            onClick={() => void loadEvents()}
            disabled={loading}
            className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-app)] hover:bg-white/5 border border-[var(--border-card)] text-[11px] font-mono text-[var(--text-secondary)] flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && <p role="alert" className="text-xs text-red-400 mb-2">{error}</p>}

      {events.length === 0 ? (
        <p className="text-xs text-[var(--text-secondary)]">{loading ? 'Loading audit events...' : 'No audit events recorded yet.'}</p>
      ) : (
        <div className="space-y-1.5">
          {events.map(event => (
            <div key={event.id} className="p-2.5 rounded-xl bg-[var(--bg-app)] border border-[var(--border-card)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border ${OUTCOME_STYLES[event.outcome] || OUTCOME_STYLES.FAILURE}`}>
                    {event.outcome}
                  </span>
                  <span className="text-[11px] font-mono font-semibold text-[var(--text-primary)]">{event.action}</span>
                  <span className="text-[10px] font-mono text-[var(--text-muted)]">{event.category}</span>
                </div>
                <span className="text-[10px] font-mono text-[var(--text-muted)]">{new Date(event.timestamp).toLocaleString()}</span>
              </div>
              <div className="mt-1 text-[10px] font-mono text-[var(--text-secondary)] truncate">
                {event.target ? <span className="text-[var(--text-primary)]">{event.target}</span> : <span className="italic">no target</span>}
                <span className="text-[var(--text-muted)]"> · {event.actor}</span>
              </div>
              {event.details && Object.keys(event.details).length > 0 && (
                <div className="mt-1 text-[10px] font-mono text-[var(--text-muted)] break-all">{detailsPreview(event.details)}</div>
              )}
            </div>
          ))}
          {events.length < total && (
            <button
              type="button"
              onClick={() => setLimit(previous => Math.min(200, previous + 30))}
              disabled={loading}
              className="w-full py-1.5 rounded-lg border border-[var(--border-card)] text-[11px] font-mono text-[var(--text-secondary)] hover:bg-white/5 disabled:opacity-50"
            >
              Load more ({events.length} of {total})
            </button>
          )}
        </div>
      )}
    </section>
  );
}
