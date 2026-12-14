import { useCallback, useEffect, useMemo, useState } from 'react';
import { format } from 'date-fns';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Database,
  Loader2,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
  Zap,
} from 'lucide-react';
import type { RiskCveRow, RiskEnrichmentRefreshResult, RiskTrendPoint, RiskTrendResult } from '../types/global';

const CHART_WIDTH = 720;
const CHART_HEIGHT = 220;
const CHART_PADDING = { top: 16, right: 16, bottom: 28, left: 38 };
const HIGH_EPSS_LABEL = '10%';

function formatPct(value: number | null): string {
  return value === null ? '—' : `${(value * 100).toFixed(1)}%`;
}

function formatWhen(value: string | null): string {
  if (!value) return 'never';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : format(parsed, 'MMM d, yyyy HH:mm');
}

function scoreTone(score: number): { text: string; badge: string; label: string } {
  if (score >= 50) return { text: 'text-rose-300', badge: 'bg-rose-500/15 border-rose-500/30 text-rose-300', label: 'Critical' };
  if (score >= 35) return { text: 'text-orange-300', badge: 'bg-orange-500/15 border-orange-500/30 text-orange-300', label: 'High' };
  if (score >= 20) return { text: 'text-amber-300', badge: 'bg-amber-500/15 border-amber-500/30 text-amber-300', label: 'Moderate' };
  if (score >= 10) return { text: 'text-sky-300', badge: 'bg-sky-500/15 border-sky-500/30 text-sky-300', label: 'Low' };
  return { text: 'text-emerald-300', badge: 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300', label: 'Minimal' };
}

function coverageBadge(coverage: RiskTrendPoint['coverage']): string {
  if (coverage === 'FULL') return 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30';
  if (coverage === 'PARTIAL') return 'bg-amber-500/10 text-amber-300 border-amber-500/30';
  return 'bg-rose-500/10 text-rose-300 border-rose-500/30';
}

function RiskTrendChart({ points }: { points: RiskTrendPoint[] }) {
  const innerWidth = CHART_WIDTH - CHART_PADDING.left - CHART_PADDING.right;
  const innerHeight = CHART_HEIGHT - CHART_PADDING.top - CHART_PADDING.bottom;

  const xFor = (index: number) => {
    if (points.length <= 1) return CHART_PADDING.left + innerWidth / 2;
    return CHART_PADDING.left + (index / (points.length - 1)) * innerWidth;
  };
  const yFor = (score: number) => CHART_PADDING.top + innerHeight - (Math.min(100, Math.max(0, score)) / 100) * innerHeight;

  const linePath = points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${xFor(index)} ${yFor(point.riskScore)}`).join(' ');
  const areaPath = points.length > 0
    ? `${linePath} L ${xFor(points.length - 1)} ${CHART_PADDING.top + innerHeight} L ${xFor(0)} ${CHART_PADDING.top + innerHeight} Z`
    : '';

  const labelIndexes = useMemo(() => {
    if (points.length <= 1) return [0];
    const count = Math.min(6, points.length);
    const indexes = new Set<number>();
    for (let step = 0; step < count; step += 1) {
      indexes.add(Math.round((step / (count - 1)) * (points.length - 1)));
    }
    return Array.from(indexes);
  }, [points.length]);

  return (
    <svg
      viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
      className="w-full h-56"
      role="img"
      aria-label="Internal risk score trend across recent scans"
    >
      <defs>
        <linearGradient id="risk-area" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--accent-primary)" stopOpacity="0.28" />
          <stop offset="100%" stopColor="var(--accent-primary)" stopOpacity="0.02" />
        </linearGradient>
      </defs>
      {[0, 25, 50, 75, 100].map(value => (
        <g key={value}>
          <line
            x1={CHART_PADDING.left}
            x2={CHART_PADDING.left + innerWidth}
            y1={yFor(value)}
            y2={yFor(value)}
            stroke="var(--border-card)"
            strokeWidth="1"
            strokeDasharray={value === 0 ? undefined : '4 6'}
          />
          <text x={CHART_PADDING.left - 8} y={yFor(value) + 3} textAnchor="end" fontSize="10" fill="var(--text-muted)" fontFamily="monospace">
            {value}
          </text>
        </g>
      ))}
      {points.length > 1 && <path d={areaPath} fill="url(#risk-area)" />}
      {points.length > 1 && (
        <path d={linePath} fill="none" stroke="var(--accent-primary)" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
      )}
      {points.map((point, index) => (
        <g key={point.scanId}>
          <circle cx={xFor(index)} cy={yFor(point.riskScore)} r="4" fill="var(--accent-primary)" stroke="var(--bg-card)" strokeWidth="2">
            <title>{`${format(new Date(point.startTime), 'MMM d, yyyy HH:mm')} · risk ${point.riskScore}/100 · ${point.counts.critical} critical / ${point.counts.high} high · coverage ${point.coverage}`}</title>
          </circle>
        </g>
      ))}
      {labelIndexes.map(index => {
        const point = points[index];
        if (!point) return null;
        return (
          <text
            key={`label-${point.scanId}`}
            x={xFor(index)}
            y={CHART_HEIGHT - 8}
            textAnchor="middle"
            fontSize="9"
            fill="var(--text-muted)"
            fontFamily="monospace"
          >
            {format(new Date(point.startTime), 'MMM d')}
          </text>
        );
      })}
    </svg>
  );
}

function SummaryCard({
  icon: Icon,
  label,
  value,
  detail,
  tone,
}: {
  icon: typeof TrendingUp;
  label: string;
  value: string;
  detail: string;
  tone: string;
}) {
  return (
    <div className="theme-card rounded-2xl p-4 shadow-sm">
      <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
        <Icon className={`w-3.5 h-3.5 ${tone}`} />
        <span>{label}</span>
      </div>
      <div className={`mt-2 text-2xl font-bold font-mono ${tone}`}>{value}</div>
      <p className="mt-1 text-[11px] text-[var(--text-secondary)] leading-snug">{detail}</p>
    </div>
  );
}

export default function RiskTrends() {
  const [trend, setTrend] = useState<RiskTrendResult | null>(null);
  const [target, setTarget] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'warn' | 'error'; text: string } | null>(null);

  const loadTrend = useCallback(async (selectedTarget?: string) => {
    if (!window.api?.getRiskTrend) {
      setError('Risk trend API is unavailable in this build.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const result = await window.api.getRiskTrend({ target: selectedTarget || undefined, limit: 20 });
      setTrend(result);
      setTarget(result.target || selectedTarget || '');
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTrend();
  }, [loadTrend]);

  const points = useMemo(() => trend?.points ?? [], [trend]);
  const latestCves = trend?.latestCves ?? [];
  const latest = points.length > 0 ? points[points.length - 1] : null;
  const latestScore = latest ? scoreTone(latest.riskScore) : null;
  const enrichment = trend?.enrichment.status;
  const cacheMissing = trend?.enrichment.missingCves ?? 0;
  const fetchedAt = enrichment
    ? [enrichment.epssFetchedAt, enrichment.kevFetchedAt]
        .filter((value): value is string => Boolean(value))
        .sort()
        .pop() ?? null
    : null;

  const handleTargetChange = (value: string) => {
    setTarget(value);
    setNotice(null);
    void loadTrend(value);
  };

  const handleRefresh = async () => {
    if (!window.api?.refreshRiskEnrichment || !target) return;
    setRefreshing(true);
    setNotice(null);
    try {
      const result: RiskEnrichmentRefreshResult = await window.api.refreshRiskEnrichment(target);
      if (result.requested === 0) {
        setNotice({ kind: 'warn', text: 'No CVE identifiers were found in recorded findings for this target.' });
      } else if (result.success) {
        setNotice({
          kind: 'ok',
          text: `Enrichment refreshed for ${result.requested} CVE${result.requested === 1 ? '' : 's'}: ${result.epssCount} EPSS scores and ${result.kevCount} KEV matches.`
        });
      } else {
        setNotice({
          kind: 'warn',
          text: `Offline or partial refresh — showing cached intelligence. ${result.error || ''}`.trim()
        });
      }
      await loadTrend(target);
    } catch (refreshError) {
      setNotice({
        kind: 'error',
        text: refreshError instanceof Error ? refreshError.message : String(refreshError)
      });
    } finally {
      setRefreshing(false);
    }
  };

  const reversedPoints = useMemo(() => [...points].reverse(), [points]);

  return (
    <div className="flex flex-col h-full space-y-5 max-w-6xl mx-auto pb-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-[var(--accent-primary)]/10 border border-[var(--border-glow)]">
            <TrendingUp className="w-5 h-5 text-[var(--accent-primary)]" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-[var(--text-primary)]">Risk Trend & Exploit Intelligence</h1>
            <p className="text-xs text-[var(--text-secondary)]">
              Internal risk posture over time, correlated with EPSS scores and the CISA KEV catalog.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="risk-target" className="sr-only">Target</label>
          <select
            id="risk-target"
            value={target}
            onChange={event => handleTargetChange(event.target.value)}
            disabled={!trend || trend.targets.length === 0 || loading}
            className="max-w-[320px] bg-[var(--bg-card)] border border-[var(--border-card)] rounded-xl px-3 py-2 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-primary)] disabled:opacity-50"
          >
            {trend?.targets.length === 0 && <option value="">No targets</option>}
            {trend?.targets.map(option => (
              <option key={option} value={option}>{option}</option>
            ))}
          </select>
          <button
            onClick={() => void handleRefresh()}
            disabled={refreshing || loading || !target}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[var(--accent-primary)] hover:bg-[var(--accent-primary)]/10 border border-[var(--border-glow)] rounded-xl transition-all cursor-pointer disabled:opacity-50"
            title="Fetch EPSS scores and the CISA KEV catalog; cached data stays available offline"
          >
            {refreshing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            <span>{refreshing ? 'Refreshing...' : 'Refresh intelligence'}</span>
          </button>
        </div>
      </div>

      {notice && (
        <div className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs ${
          notice.kind === 'ok'
            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
            : notice.kind === 'warn'
              ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
        }`}>
          <span>{notice.text}</span>
          <button onClick={() => setNotice(null)} className="shrink-0 opacity-70 hover:opacity-100 cursor-pointer">Dismiss</button>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-[var(--border-card)] bg-[var(--bg-surface)] px-4 py-2 text-[11px] text-[var(--text-muted)]">
        <span className="inline-flex items-center gap-1.5">
          <Database className="w-3.5 h-3.5" />
          Cache: {enrichment?.cachedCves ?? 0} CVEs · {enrichment?.kevCves ?? 0} KEV
        </span>
        <span>Updated: {formatWhen(fetchedAt)}</span>
        <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border ${
          enrichment?.stale
            ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
            : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
        }`}>
          {enrichment?.stale ? 'Stale cache' : 'Fresh cache'}
        </span>
        {cacheMissing > 0 && <span className="text-amber-300">{cacheMissing} CVE{cacheMissing === 1 ? '' : 's'} not enriched</span>}
        {enrichment?.lastError && (
          <span className="text-amber-300/90 truncate max-w-[420px]" title={enrichment.lastError}>
            Last refresh: {enrichment.lastError}
          </span>
        )}
        {enrichment?.kevCatalogVersion && <span className="font-mono">KEV {enrichment.kevCatalogVersion}</span>}
      </div>

      {loading ? (
        <div className="theme-card rounded-2xl flex-1 flex items-center justify-center py-24 text-[var(--text-muted)]">
          <Loader2 className="w-5 h-5 animate-spin mr-2" />
          <span className="text-xs">Loading risk history...</span>
        </div>
      ) : points.length === 0 ? (
        <div className="theme-card rounded-2xl flex-1 flex flex-col items-center justify-center py-20 text-center px-6">
          <ShieldAlert className="w-9 h-9 text-[var(--text-muted)] opacity-50 mb-3" />
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">No terminal scans available</h2>
          <p className="mt-1 text-xs text-[var(--text-secondary)] max-w-md leading-relaxed">
            Risk trends are calculated from completed, degraded, partial, failed, or stopped scans.
            Run an assessment from the dashboard to establish the first data point.
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <SummaryCard
              icon={Activity}
              label="Latest risk score"
              value={latest ? `${latest.riskScore}/100` : '—'}
              detail={latest ? `${latestScore?.label} · ${latest.counts.total} finding${latest.counts.total === 1 ? '' : 's'}` : 'No data'}
              tone={latestScore?.text ?? 'text-[var(--text-primary)]'}
            />
            <SummaryCard
              icon={Zap}
              label="KEV exposure"
              value={latest ? String(latest.exploit.kevFindings) : '0'}
              detail={latest ? `${latest.exploit.kevCves} CVE${latest.exploit.kevCves === 1 ? '' : 's'} in CISA KEV · ${latest.exploit.kevDueSoonFindings} due soon` : 'No data'}
              tone={latest && latest.exploit.kevFindings > 0 ? 'text-rose-300' : 'text-emerald-300'}
            />
            <SummaryCard
              icon={TrendingUp}
              label={`High EPSS (≥ ${HIGH_EPSS_LABEL})`}
              value={latest ? String(latest.exploit.highEpssFindings) : '0'}
              detail={latest ? `Max EPSS ${formatPct(latest.exploit.maxEpss)} · avg ${formatPct(latest.exploit.avgEpss)}` : 'No data'}
              tone={latest && latest.exploit.highEpssFindings > 0 ? 'text-amber-300' : 'text-emerald-300'}
            />
            <SummaryCard
              icon={ShieldAlert}
              label="CVEs in latest scan"
              value={latest ? String(latest.exploit.uniqueCves) : '0'}
              detail={latest ? `${latest.exploit.enrichedCves} enriched · ${latest.exploit.scoredCves} with EPSS` : 'No data'}
              tone="text-sky-300"
            />
          </div>

          <div className="theme-card rounded-2xl p-4 shadow-sm">
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">Internal risk score</h2>
              <span className="text-[11px] text-[var(--text-muted)]">
                Weighted findings only (Critical 10 · High 6 · Medium 3 · Low 1), capped at 100
              </span>
            </div>
            <RiskTrendChart points={points} />
            <p className="text-[10px] text-[var(--text-muted)] mt-1">
              This internal index is not CVSS, EPSS, or a CISA KEV score. Exploit intelligence is shown separately below.
            </p>
          </div>

          <div className="theme-card rounded-2xl overflow-hidden shadow-sm">
            <div className="px-4 py-3 border-b border-[var(--border-card)] flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">Assessment history</h2>
              <span className="text-[11px] font-mono text-[var(--text-muted)]">{points.length} scan{points.length === 1 ? '' : 's'} · newest first</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-[var(--bg-surface)] text-[var(--text-muted)] font-mono uppercase tracking-wider border-b border-[var(--border-card)]">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Scan</th>
                    <th className="px-3 py-2.5 font-semibold">Coverage</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Risk</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Crit</th>
                    <th className="px-3 py-2.5 font-semibold text-right">High</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Med</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Low</th>
                    <th className="px-3 py-2.5 font-semibold text-right">KEV</th>
                    <th className="px-3 py-2.5 font-semibold text-right">EPSS ≥ {HIGH_EPSS_LABEL}</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Max EPSS</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-card)]/50">
                  {reversedPoints.map(point => {
                    const tone = scoreTone(point.riskScore);
                    return (
                      <tr key={point.scanId} className="hover:bg-white/[0.02] transition-colors">
                        <td className="px-4 py-2.5">
                          <div className="font-mono text-[11px] text-[var(--text-primary)]">{point.scanId}</div>
                          <div className="text-[10px] text-[var(--text-muted)]">{format(new Date(point.startTime), 'MMM d, yyyy HH:mm')}</div>
                        </td>
                        <td className="px-3 py-2.5">
                          <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-mono uppercase font-bold border ${coverageBadge(point.coverage)}`}>
                            {point.coverage}
                          </span>
                        </td>
                        <td className={`px-3 py-2.5 text-right font-mono font-bold ${tone.text}`}>{point.riskScore}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-rose-300">{point.counts.critical}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-orange-300">{point.counts.high}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-amber-300">{point.counts.medium}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-emerald-300">{point.counts.low}</td>
                        <td className={`px-3 py-2.5 text-right font-mono ${point.exploit.kevFindings > 0 ? 'text-rose-300 font-bold' : 'text-[var(--text-muted)]'}`}>
                          {point.exploit.kevFindings}
                        </td>
                        <td className={`px-3 py-2.5 text-right font-mono ${point.exploit.highEpssFindings > 0 ? 'text-amber-300' : 'text-[var(--text-muted)]'}`}>
                          {point.exploit.highEpssFindings}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-[var(--text-secondary)]">{formatPct(point.exploit.maxEpss)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="theme-card rounded-2xl overflow-hidden shadow-sm">
            <div className="px-4 py-3 border-b border-[var(--border-card)] flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">Exploit intelligence · latest scan</h2>
                <p className="text-[11px] text-[var(--text-secondary)]">
                  CVE-level EPSS and KEV signals for {latest?.scanId}. Enrichment is informational; validate exposure before remediation.
                </p>
              </div>
              {latest?.exploit.uniqueCves === 0 && (
                <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  No CVE identifiers in this scan
                </span>
              )}
            </div>
            {latestCves.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-[var(--text-muted)]">
                No CVE identifiers were recorded in the latest scan. Run engines that report CVEs (for example nuclei or advisory correlation), or import findings with CVE fields.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-[var(--bg-surface)] text-[var(--text-muted)] font-mono uppercase tracking-wider border-b border-[var(--border-card)]">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">CVE</th>
                      <th className="px-3 py-2.5 font-semibold">KEV</th>
                      <th className="px-3 py-2.5 font-semibold text-right">EPSS</th>
                      <th className="px-3 py-2.5 font-semibold text-right">Percentile</th>
                      <th className="px-3 py-2.5 font-semibold">KEV due</th>
                      <th className="px-4 py-2.5 font-semibold">Finding</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-card)]/50">
                    {latestCves.map((row: RiskCveRow) => (
                      <tr key={row.cveId} className="hover:bg-white/[0.02] transition-colors">
                        <td className="px-4 py-2.5 font-mono text-[11px] text-[var(--text-primary)]">
                          {row.cveId}
                          <span className="ml-2 text-[10px] text-[var(--text-muted)]">×{row.count}</span>
                        </td>
                        <td className="px-3 py-2.5">
                          {row.kev ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase border bg-rose-500/15 border-rose-500/30 text-rose-300">
                              <Zap className="w-3 h-3" /> Known
                            </span>
                          ) : (
                            <span className="text-[10px] text-[var(--text-muted)]">—</span>
                          )}
                          {row.kev && row.kevName && (
                            <div className="mt-1 text-[10px] text-[var(--text-secondary)] max-w-[220px] truncate" title={row.kevName}>{row.kevName}</div>
                          )}
                        </td>
                        <td className={`px-3 py-2.5 text-right font-mono ${
                          row.epssScore === null ? 'text-[var(--text-muted)]' : row.epssScore >= 0.1 ? 'text-amber-300 font-bold' : 'text-[var(--text-secondary)]'
                        }`}>
                          {formatPct(row.epssScore)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-[var(--text-secondary)]">{formatPct(row.epssPercentile)}</td>
                        <td className="px-3 py-2.5 text-[11px] text-[var(--text-secondary)]">
                          {row.kevDueDate ? format(new Date(row.kevDueDate), 'MMM d, yyyy') : '—'}
                          {row.kevRansomware && (
                            <span className="ml-2 text-[10px] text-rose-300 font-semibold">ransomware</span>
                          )}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="text-[11px] text-[var(--text-primary)] truncate max-w-[320px]" title={row.sampleFinding}>{row.sampleFinding}</div>
                          <div className="text-[10px] font-mono text-[var(--text-muted)]">{row.scanner} · {row.severity}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {cacheMissing > 0 && (
              <div className="px-4 py-2.5 border-t border-[var(--border-card)] bg-amber-500/5 text-[11px] text-amber-300/90">
                {cacheMissing} CVE{cacheMissing === 1 ? '' : 's'} lack cached EPSS/KEV data. Click "Refresh intelligence" while online; cached values remain available offline.
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
