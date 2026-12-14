import { useCallback, useEffect, useState } from 'react';
import type { ScanQueueSnapshot, ScanSchedulePublic } from '../types/global';

const QUEUE_TOOLS = [
  'nuclei', 'wapiti', 'zap', 'nikto', 'dalfox', 'corsy', 'crlfsuite',
  'subfinder', 'httpx', 'katana', 'dnsx', 'alterx', 'tlsx', 'gau',
  'whatweb', 'wafw00f', 'nmap', 'naabu', 'ffuf', 'arjun', 'sslyze'
];

const statusStyles: Record<string, string> = {
  QUEUED: 'bg-slate-500/15 text-slate-300',
  RUNNING: 'bg-amber-500/15 text-amber-300',
  COMPLETED: 'bg-emerald-500/15 text-emerald-300',
  DEGRADED: 'bg-orange-500/15 text-orange-300',
  PARTIAL: 'bg-orange-500/15 text-orange-300',
  FAILED: 'bg-rose-500/15 text-rose-300',
  STOPPED: 'bg-rose-500/15 text-rose-300',
  CANCELLED: 'bg-slate-500/15 text-slate-300'
};

function formatTime(value?: string): string {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function buildConfig(targetUrl: string, tools: string[], scopeOrigin: string): Record<string, unknown> {
  const parsed = new URL(targetUrl);
  const config: Record<string, unknown> = {
    tools,
    executionMode: 'pipeline'
  };
  if (scopeOrigin.trim()) {
    const scope = new URL(scopeOrigin.trim());
    if (scope.origin !== parsed.origin) {
      throw new Error('Scope origin must match the target origin.');
    }
    config.scope = {
      id: `scope_${scope.hostname}`,
      name: `Automation scope for ${scope.hostname}`,
      targetCanonical: scope.origin,
      allowlistDomains: [scope.hostname],
      excludedPaths: [],
      excludedQueryParams: []
    };
  }
  return config;
}

export default function Automation() {
  const [snapshot, setSnapshot] = useState<ScanQueueSnapshot>({ items: [], schedules: [], runningItemId: null });
  const [target, setTarget] = useState('');
  const [label, setLabel] = useState('');
  const [scopeOrigin, setScopeOrigin] = useState('');
  const [intervalMinutes, setIntervalMinutes] = useState('60');
  const [tools, setTools] = useState<string[]>(['nuclei', 'wapiti']);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await window.api.getScanQueue();
      setSnapshot(next);
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    }
  }, []);

  useEffect(() => {
    void load();
    const unsubscribe = window.api.onScanQueueUpdate((_event, next) => setSnapshot(next));
    const timer = setInterval(() => { void load(); }, 15_000);
    return () => { unsubscribe(); clearInterval(timer); };
  }, [load]);

  const toggleTool = (tool: string) => {
    setTools(current => current.includes(tool) ? current.filter(item => item !== tool) : [...current, tool]);
  };

  const prepare = (): { url: string; config: Record<string, unknown> } => {
    if (!target.trim()) throw new Error('Enter a target URL first.');
    const normalized = /^https?:\/\//i.test(target.trim()) ? target.trim() : `https://${target.trim()}`;
    const url = new URL(normalized);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Target must use http or https.');
    if (tools.length === 0) throw new Error('Select at least one engine.');
    return { url: url.toString(), config: buildConfig(url.toString(), tools, scopeOrigin) };
  };

  const run = async (action: 'queue' | 'schedule') => {
    setBusy(true);
    setNotice(null);
    try {
      const { url, config } = prepare();
      if (action === 'queue') {
        await window.api.enqueueScan(url, config, label.trim() || undefined);
        setNotice({ kind: 'ok', text: 'Scan queued. It starts as soon as no other scan is running.' });
      } else {
        const interval = Number(intervalMinutes);
        await window.api.createScanSchedule({
          label: label.trim() || new URL(url).hostname,
          targetUrl: url,
          config,
          intervalMinutes: interval
        });
        setNotice({ kind: 'ok', text: `Recurring scan scheduled every ${interval} minutes.` });
      }
      await load();
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const cancelItem = async (itemId: string) => {
    setBusy(true);
    try {
      const result = await window.api.cancelQueueItem(itemId);
      if (!result.success) throw new Error(result.error || 'Could not cancel the queue item.');
      await load();
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const toggleSchedule = async (schedule: ScanSchedulePublic) => {
    setBusy(true);
    try {
      await window.api.updateScanSchedule(schedule.id, { enabled: !schedule.enabled });
      await load();
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const removeSchedule = async (scheduleId: string) => {
    if (pendingDelete !== scheduleId) {
      setPendingDelete(scheduleId);
      return;
    }
    setPendingDelete(null);
    setBusy(true);
    try {
      await window.api.deleteScanSchedule(scheduleId);
      await load();
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const fieldClass = 'w-full rounded p-2 text-sm bg-[var(--bg-card)] border border-[var(--border-card)]';

  return (
    <div className="max-w-6xl mx-auto space-y-5 pb-12 select-text">
      <div>
        <h1 className="text-xl font-bold">Automation &amp; Continuous Monitoring</h1>
        <p className="text-sm text-[var(--text-secondary)] mt-1">
          Queue authorized scans or run them on a recurring schedule. Queued runs execute one at a time,
          preserve the selected engines, and record a normal scan history entry.
        </p>
      </div>

      <section className="theme-card rounded-xl p-4 space-y-3">
        <h2 className="font-semibold">New queued or recurring scan</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <label className="block text-xs md:col-span-2">Target URL
            <input aria-label="Automation target URL" className={fieldClass} value={target} onChange={event => setTarget(event.target.value)} placeholder="https://app.example.com" />
          </label>
          <label className="block text-xs">Label (optional)
            <input aria-label="Automation label" className={fieldClass} value={label} onChange={event => setLabel(event.target.value)} placeholder="Nightly portal check" />
          </label>
          <label className="block text-xs">Scope origin (optional)
            <input aria-label="Automation scope origin" className={fieldClass} value={scopeOrigin} onChange={event => setScopeOrigin(event.target.value)} placeholder="https://app.example.com" />
          </label>
          <label className="block text-xs">Recurring interval (minutes)
            <input aria-label="Recurring interval" type="number" min={5} max={43200} className={fieldClass} value={intervalMinutes} onChange={event => setIntervalMinutes(event.target.value)} />
          </label>
          <div className="text-xs text-[var(--text-secondary)] self-end pb-2">
            Interval must be between 5 minutes and 30 days. Manual queue runs ignore the interval.
          </div>
        </div>

        <fieldset>
          <legend className="text-xs mb-2">Engines</legend>
          <div className="flex flex-wrap gap-2">
            {QUEUE_TOOLS.map(tool => (
              <label key={tool} className={`text-xs rounded border px-2 py-1 cursor-pointer ${tools.includes(tool) ? 'border-[var(--accent-primary)] text-[var(--accent-primary)]' : 'border-[var(--border-card)] text-[var(--text-secondary)]'}`}>
                <input type="checkbox" className="sr-only" checked={tools.includes(tool)} onChange={() => toggleTool(tool)} />
                {tool}
              </label>
            ))}
          </div>
        </fieldset>

        <div className="flex gap-2">
          <button disabled={busy} onClick={() => void run('queue')} className="rounded bg-[var(--accent-primary)] px-3 py-2 text-sm font-semibold disabled:opacity-50">Add to queue</button>
          <button disabled={busy} onClick={() => void run('schedule')} className="rounded border border-[var(--border-card)] px-3 py-2 text-sm font-semibold disabled:opacity-50">Create recurring schedule</button>
        </div>
        {notice && <p role={notice.kind === 'error' ? 'alert' : 'status'} className={notice.kind === 'error' ? 'text-sm text-rose-400' : 'text-sm text-emerald-400'}>{notice.text}</p>}
      </section>

      <section className="theme-card rounded-xl p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">Scan queue</h2>
          <button disabled={busy} onClick={() => void window.api.clearQueueFinished().then(load)} className="text-xs underline disabled:opacity-50">Clear finished items</button>
        </div>
        {snapshot.items.length === 0 && <p className="text-sm text-[var(--text-secondary)]">No queued scans yet.</p>}
        <div className="space-y-2">
          {snapshot.items.map(item => (
            <div key={item.id} className="border-t border-[var(--border-card)] pt-2 text-sm flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className={`rounded px-2 py-0.5 text-xs font-semibold ${statusStyles[item.status] || ''}`}>{item.status}</span>
              <span className="font-medium">{item.label}</span>
              <span className="text-xs text-[var(--text-secondary)] break-all">{item.targetUrl}</span>
              <span className="text-xs text-[var(--text-muted)]">{item.tools.join(', ') || 'default engines'}</span>
              <span className="text-xs text-[var(--text-muted)]">queued {formatTime(item.createdAt)}</span>
              {item.scanId && <span className="text-xs font-mono text-[var(--text-muted)]">{item.scanId}</span>}
              {item.error && <span className="text-xs text-rose-400 w-full">{item.error}</span>}
              {(item.status === 'QUEUED' || item.status === 'RUNNING') && (
                <button disabled={busy} onClick={() => void cancelItem(item.id)} className="ml-auto text-xs underline text-rose-300 disabled:opacity-50">Cancel</button>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="theme-card rounded-xl p-4 space-y-3">
        <h2 className="font-semibold">Recurring monitoring schedules</h2>
        {snapshot.schedules.length === 0 && <p className="text-sm text-[var(--text-secondary)]">No recurring schedules configured.</p>}
        <div className="space-y-3">
          {snapshot.schedules.map(schedule => (
            <div key={schedule.id} className="border-t border-[var(--border-card)] pt-2 text-sm">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className={`rounded px-2 py-0.5 text-xs font-semibold ${schedule.enabled ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-500/15 text-slate-300'}`}>{schedule.enabled ? 'ENABLED' : 'PAUSED'}</span>
                <span className="font-medium">{schedule.label}</span>
                <span className="text-xs text-[var(--text-secondary)] break-all">{schedule.targetUrl}</span>
                <span className="text-xs text-[var(--text-muted)]">every {schedule.intervalMinutes} min</span>
                <div className="ml-auto flex gap-2">
                  <button disabled={busy} onClick={() => void toggleSchedule(schedule)} className="text-xs underline disabled:opacity-50">{schedule.enabled ? 'Pause' : 'Enable'}</button>
                  <button disabled={busy || !schedule.enabled} onClick={() => void window.api.runScanScheduleNow(schedule.id).then(load)} className="text-xs underline disabled:opacity-50">Run now</button>
                  <button disabled={busy} onClick={() => void removeSchedule(schedule.id)} className="text-xs underline text-rose-300 disabled:opacity-50">{pendingDelete === schedule.id ? 'Confirm delete' : 'Delete'}</button>
                </div>
              </div>
              <div className="text-xs text-[var(--text-muted)] mt-1">
                Next run {formatTime(schedule.nextRunAt)} · Last run {formatTime(schedule.lastRunAt)} · {schedule.tools.join(', ') || 'default engines'}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
