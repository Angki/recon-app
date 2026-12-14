import { useState, useEffect } from 'react';
import { 
  Settings as SettingsIcon, Save, ShieldAlert, Cpu, Network, Database, 
  Wrench, Globe, TerminalSquare, Key, Sparkles, RefreshCw, CheckCircle2, XCircle, Activity, Bot, Box,
  HardDrive, Trash2, RotateCcw, AlertTriangle, Archive, Camera, FileText, Download, ShieldCheck, ExternalLink
} from 'lucide-react';
import { ToolsHubModal } from '../components/ToolsHubModal';
import { AuditTrailPanel } from '../components/AuditTrailPanel';
import WordlistManager from '../components/WordlistManager';
import type { AppBuildInfo, UpdateCheckResult } from '../types/global';

interface InputFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: string;
  icon?: React.ElementType;
}

const InputField = ({ label, value, onChange, placeholder, hint, icon: Icon }: InputFieldProps) => (
  <div className="flex flex-col space-y-1.5">
    <label className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-2">
      {Icon && <Icon className="w-3.5 h-3.5 text-[var(--accent-primary)]" />}
      {label}
    </label>
    <input 
      type="text" 
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className="w-full bg-[var(--bg-app)] border border-[var(--border-card)] rounded-xl px-3.5 py-2 text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-primary)] focus:ring-1 focus:ring-[var(--accent-primary)] font-mono text-xs transition-all placeholder:[var(--text-muted)] shadow-inner"
    />
    {hint && <p className="text-[11px] text-[var(--text-muted)]">{hint}</p>}
  </div>
);

export default function SettingsPage() {
  const [nucleiPath, setNucleiPath] = useState('nuclei');
  const [nucleiTemplatesPath, setNucleiTemplatesPath] = useState('');
  const [wapitiPath, setWapitiPath] = useState('wapiti');
  const [subfinderPath, setSubfinderPath] = useState('subfinder');
  const [httpxPath, setHttpxPath] = useState('httpx');
  const [nmapPath, setNmapPath] = useState('nmap');
  const [zapPath, setZapPath] = useState('zap.bat');
  const [katanaPath, setKatanaPath] = useState('katana');
  const [ffufPath, setFfufPath] = useState('ffuf');
  const [naabuPath, setNaabuPath] = useState('naabu');
  const [dnsxPath, setDnsxPath] = useState('dnsx');
  const [tlsxPath, setTlsxPath] = useState('tlsx');
  const [alterxPath, setAlterxPath] = useState('alterx');
  const [appscanPath, setAppscanPath] = useState('C:\\Program Files (x86)\\HCL\\AppScan Standard\\AppScanCMD.exe');
  const [netsparkerPath, setNetsparkerPath] = useState('C:\\Program Files (x86)\\Invicti Professional Edition\\Netsparker.exe');
  const [acunetixUrl, setAcunetixUrl] = useState('https://127.0.0.1:13443');
  const [acunetixApiKey, setAcunetixApiKey] = useState('');
  const [acunetixEmail, setAcunetixEmail] = useState('admin@admin.com');
  const [acunetixPassword, setAcunetixPassword] = useState('');
  const [acunetixProfileId, setAcunetixProfileId] = useState('11111111-1111-1111-1111-111111111111');
  const [wordlistPath, setWordlistPath] = useState('');
  const [proxyUrl, setProxyUrl] = useState('');
  const [proxyUsername, setProxyUsername] = useState('');
  const [proxyPassword, setProxyPassword] = useState('');
  const [proxyBypass, setProxyBypass] = useState('127.0.0.1,localhost');
  const [customCaPath, setCustomCaPath] = useState('');
  const [desktopNotifications, setDesktopNotifications] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [webhookBusy, setWebhookBusy] = useState(false);
  const [webhookNotice, setWebhookNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [aiProvider, setAiProvider] = useState('ollama');
  const [aiBaseUrl, setAiBaseUrl] = useState('http://127.0.0.1:11434');
  const [aiModel, setAiModel] = useState('qwen2.5:7b');
  const [aiPolicy, setAiPolicy] = useState<'local-only' | 'hybrid' | 'cloud-allowed'>('local-only');
  const [aiUseStructuredFindings, setAiUseStructuredFindings] = useState(true);
  const [aiApiKey, setAiApiKey] = useState('');
  const [wpscanApiToken, setWpscanApiToken] = useState('');
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<{ success?: boolean; message?: string; latencyMs?: number; modelCount?: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [showToolsHub, setShowToolsHub] = useState(false);
  const [dockerStatus, setDockerStatus] = useState<{ installed: boolean; running: boolean; version?: string; desktopExecutable?: string } | null>(null);
  const [startingDocker, setStartingDocker] = useState(false);
  const [retentionDays, setRetentionDays] = useState('30');
  const [retentionMaxMb, setRetentionMaxMb] = useState('2048');
  const [requireToolChecksum, setRequireToolChecksum] = useState(false);
  const [screenshotCapture, setScreenshotCapture] = useState(false);
  const [screenshotMaxCount, setScreenshotMaxCount] = useState('3');
  const [screenshotTimeoutMs, setScreenshotTimeoutMs] = useState('15000');
  const [reportBrandName, setReportBrandName] = useState('');
  const [reportBrandClassification, setReportBrandClassification] = useState('');
  const [updateFeedUrl, setUpdateFeedUrl] = useState('');
  const [buildInfo, setBuildInfo] = useState<AppBuildInfo | null>(null);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [storageUsage, setStorageUsage] = useState<{ totalBytes: number; scans: Array<{ scanId: string; bytes: number; lastModified: string }> } | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [cleanupResult, setCleanupResult] = useState<{ scansPruned: number; removedFiles: number; freedBytes: number; totalBytes: number; overBudget: boolean } | null>(null);
  const [backups, setBackups] = useState<Array<{ filename: string; sizeBytes: number; createdAt: string }>>([]);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupNotice, setBackupNotice] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<string | null>(null);

  const fetchOllamaModels = async (baseUrl?: string) => {
    if (!window.api?.getOllamaModels) return;
    setLoadingModels(true);
    try {
      const res = await window.api.getOllamaModels(baseUrl || aiBaseUrl);
      if (res.success && res.models && res.models.length > 0) {
        setAvailableModels(res.models);
      }
    } catch {
      // ignore
    } finally {
      setLoadingModels(false);
    }
  };

  const handleTestConnection = async () => {
    if (!window.api?.testAiConnection) return;
    setTestingConnection(true);
    setConnectionStatus(null);
    try {
      const res = await window.api.testAiConnection(aiProvider, aiBaseUrl);
      setConnectionStatus(res);
      if (res.success && aiProvider === 'ollama') {
        fetchOllamaModels(aiBaseUrl);
      }
    } catch (e: any) {
      setConnectionStatus({ success: false, message: e.message || 'Connection failed' });
    } finally {
      setTestingConnection(false);
    }
  };

  const checkDocker = async () => {
    if (!window.api?.getDockerStatus) return;
    try {
      const res = await window.api.getDockerStatus();
      setDockerStatus(res);
    } catch {
      // ignore
    }
  };

  const formatBytes = (bytes: number) => {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    return `${(bytes / Math.pow(1024, exponent)).toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`;
  };

  const refreshStorageUsage = async () => {
    if (!window.api?.getStorageUsage) return;
    try {
      setStorageUsage(await window.api.getStorageUsage());
    } catch {
      // ignore
    }
  };

  const handleTestWebhook = async () => {
    if (!window.api?.testWebhook) return;
    setWebhookBusy(true);
    setWebhookNotice(null);
    try {
      await window.api.saveSettings({ webhookUrl, webhookSecret, desktopNotifications });
      const result = await window.api.testWebhook();
      setWebhookNotice(result.success
        ? { kind: 'ok', text: `Webhook accepted${result.statusCode ? ` (HTTP ${result.statusCode})` : ''}.` }
        : { kind: 'error', text: result.error || 'Webhook delivery failed.' });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setWebhookNotice({ kind: 'error', text: message });
    } finally {
      setWebhookBusy(false);
    }
  };

  const handleCleanup = async () => {
    if (!window.api?.enforceArtifactRetention) return;
    setCleaning(true);
    setCleanupResult(null);
    try {
      await window.api.saveSettings({
        artifactRetentionDays: Math.max(0, Number(retentionDays) || 0),
        artifactRetentionMaxMb: Math.max(0, Number(retentionMaxMb) || 0),
      });
      const result = await window.api.enforceArtifactRetention();
      setCleanupResult(result);
      await refreshStorageUsage();
    } finally {
      setCleaning(false);
    }
  };

  const refreshBackups = async () => {
    if (!window.api?.listBackups) return;
    try {
      setBackups(await window.api.listBackups());
    } catch {
      // ignore
    }
  };

  const handleCreateBackup = async () => {
    if (!window.api?.createBackup) return;
    setBackupBusy(true);
    setBackupNotice(null);
    try {
      const result = await window.api.createBackup();
      const filename = result.backupPath.split(/[\\/]/).pop();
      setBackupNotice({ kind: 'success', message: `Backup created: ${filename} (${formatBytes(result.sizeBytes)})` });
      await refreshBackups();
    } catch (error) {
      setBackupNotice({ kind: 'error', message: error instanceof Error ? error.message : 'Backup failed' });
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRestoreBackup = async (filename: string) => {
    if (!window.api?.restoreBackup) return;
    setBackupBusy(true);
    setBackupNotice(null);
    try {
      const result = await window.api.restoreBackup(filename);
      setRestoreTarget(null);
      setBackupNotice({
        kind: 'success',
        message: `Restored ${filename}: ${result.scanCount} scan(s), ${result.findingCount} finding(s). Reloading...`
      });
      await refreshBackups();
      window.setTimeout(() => window.location.reload(), 1500);
    } catch (error) {
      setBackupNotice({ kind: 'error', message: error instanceof Error ? error.message : 'Restore failed' });
      setBackupBusy(false);
    }
  };

  const handleStartDocker = async () => {
    if (!window.api?.startDocker) return;
    setStartingDocker(true);
    try {
      await window.api.startDocker();
      await checkDocker();
    } finally {
      setStartingDocker(false);
    }
  };

  const loadBuildInfo = async () => {
    if (!window.api?.getAppBuildInfo) return;
    try {
      setBuildInfo(await window.api.getAppBuildInfo());
    } catch {
      setBuildInfo(null);
    }
  };

  const handleCheckUpdates = async () => {
    if (!window.api?.checkAppUpdates) return;
    setCheckingUpdates(true);
    setUpdateResult(null);
    try {
      await window.api.saveSettings({ updateFeedUrl: updateFeedUrl.trim().slice(0, 2048) });
      setUpdateResult(await window.api.checkAppUpdates());
      await loadBuildInfo();
    } catch (error: any) {
      setUpdateResult({
        status: 'FEED_UNAVAILABLE',
        currentVersion: buildInfo?.version || 'unknown',
        checkedAt: new Date().toISOString(),
        error: error?.message || 'Update check failed.'
      });
    } finally {
      setCheckingUpdates(false);
    }
  };

  useEffect(() => {
    if (window.api) {
      window.api.getSettings().then(settings => {
        if (settings.nucleiPath) setNucleiPath(settings.nucleiPath);
        if (settings.nucleiTemplatesPath) setNucleiTemplatesPath(settings.nucleiTemplatesPath);
        if (settings.wapitiPath) setWapitiPath(settings.wapitiPath);
        if (settings.subfinderPath) setSubfinderPath(settings.subfinderPath);
        if (settings.httpxPath) setHttpxPath(settings.httpxPath);
        if (settings.nmapPath) setNmapPath(settings.nmapPath);
        if (settings.zapPath) setZapPath(settings.zapPath);
        if (settings.katanaPath) setKatanaPath(settings.katanaPath);
        if (settings.ffufPath) setFfufPath(settings.ffufPath);
        if (settings.naabuPath) setNaabuPath(settings.naabuPath);
        if (settings.dnsxPath) setDnsxPath(settings.dnsxPath);
        if (settings.tlsxPath) setTlsxPath(settings.tlsxPath);
        if (settings.alterxPath) setAlterxPath(settings.alterxPath);
        if (settings.appscanPath) setAppscanPath(settings.appscanPath);
        if (settings.netsparkerPath) setNetsparkerPath(settings.netsparkerPath);
        if (settings.acunetixUrl) setAcunetixUrl(settings.acunetixUrl);
        if (settings.acunetixApiKey) setAcunetixApiKey(settings.acunetixApiKey);
        if (settings.acunetixEmail) setAcunetixEmail(settings.acunetixEmail);
        if (settings.acunetixPassword) setAcunetixPassword(settings.acunetixPassword);
        if (settings.acunetixProfileId) setAcunetixProfileId(settings.acunetixProfileId);
        if (settings.wordlistPath) setWordlistPath(settings.wordlistPath);
        if (settings.proxyUrl !== undefined) setProxyUrl(settings.proxyUrl);
        if (settings.proxyUsername !== undefined) setProxyUsername(settings.proxyUsername);
        if (settings.proxyPassword !== undefined) setProxyPassword(settings.proxyPassword);
        if (settings.proxyBypass !== undefined) setProxyBypass(settings.proxyBypass);
        if (settings.customCaPath !== undefined) setCustomCaPath(settings.customCaPath);
        if (settings.desktopNotifications !== undefined) setDesktopNotifications(Boolean(settings.desktopNotifications));
        if (settings.webhookUrl !== undefined) setWebhookUrl(settings.webhookUrl);
        if (settings.webhookSecret !== undefined) setWebhookSecret(settings.webhookSecret);
        if (settings.aiProvider) setAiProvider(settings.aiProvider);
        if (settings.aiBaseUrl) setAiBaseUrl(settings.aiBaseUrl);
        if (settings.aiModel) setAiModel(settings.aiModel);
        if (settings.aiPolicy) setAiPolicy(settings.aiPolicy);
        if (settings.aiUseStructuredFindings !== undefined) setAiUseStructuredFindings(settings.aiUseStructuredFindings);
        if (settings.aiApiKey) setAiApiKey(settings.aiApiKey);
        if (settings.wpscanApiToken !== undefined) setWpscanApiToken(settings.wpscanApiToken);
        if (settings.artifactRetentionDays !== undefined) setRetentionDays(String(settings.artifactRetentionDays));
        if (settings.artifactRetentionMaxMb !== undefined) setRetentionMaxMb(String(settings.artifactRetentionMaxMb));
        if (settings.requireToolChecksum !== undefined) setRequireToolChecksum(Boolean(settings.requireToolChecksum));
        if (settings.screenshotCapture !== undefined) setScreenshotCapture(Boolean(settings.screenshotCapture));
        if (settings.screenshotMaxCount !== undefined) setScreenshotMaxCount(String(settings.screenshotMaxCount));
        if (settings.screenshotTimeoutMs !== undefined) setScreenshotTimeoutMs(String(settings.screenshotTimeoutMs));
        if (settings.reportBrandName !== undefined) setReportBrandName(settings.reportBrandName);
        if (settings.reportBrandClassification !== undefined) setReportBrandClassification(settings.reportBrandClassification);
        if (settings.updateFeedUrl !== undefined) setUpdateFeedUrl(settings.updateFeedUrl);

        if (settings.aiProvider === 'ollama' || !settings.aiProvider) {
          fetchOllamaModels(settings.aiBaseUrl);
        }
      });
      checkDocker();
      refreshStorageUsage();
      refreshBackups();
      loadBuildInfo();
    }
  }, []);

  const handleSave = async () => {
    setSaving(true);
    if (window.api) {
      await window.api.saveSettings({ 
        nucleiPath, nucleiTemplatesPath, wapitiPath, subfinderPath, 
        httpxPath, nmapPath, zapPath, katanaPath, ffufPath, 
        naabuPath, dnsxPath, tlsxPath, alterxPath, appscanPath, netsparkerPath,
        acunetixUrl, acunetixApiKey, acunetixEmail, acunetixPassword, acunetixProfileId, wordlistPath, 
        proxyUrl, proxyUsername, proxyPassword, proxyBypass, customCaPath,
        desktopNotifications, webhookUrl, webhookSecret,
        aiProvider, aiBaseUrl, aiModel, aiPolicy, aiUseStructuredFindings, aiApiKey, wpscanApiToken,
        artifactRetentionDays: Math.max(0, Number(retentionDays) || 0),
        artifactRetentionMaxMb: Math.max(0, Number(retentionMaxMb) || 0),
        requireToolChecksum,
        screenshotCapture,
        screenshotMaxCount: Math.min(10, Math.max(1, Number(screenshotMaxCount) || 3)),
        screenshotTimeoutMs: Math.min(60000, Math.max(5000, Number(screenshotTimeoutMs) || 15000)),
        reportBrandName: reportBrandName.trim().slice(0, 120),
        reportBrandClassification: reportBrandClassification.trim().slice(0, 40),
        updateFeedUrl: updateFeedUrl.trim().slice(0, 2048)
      });
    }
    setTimeout(() => setSaving(false), 500);
  };


  return (
    <div className="flex flex-col h-full max-w-5xl mx-auto space-y-6 pb-12">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-[var(--border-card)] pb-4 sticky top-0 bg-[var(--bg-app)]/90 backdrop-blur-md z-10 pt-2">
        <div>
          <h1 className="text-xl font-bold text-[var(--text-primary)] flex items-center gap-2.5">
            <div className="bg-[var(--accent-primary)]/10 p-2 rounded-xl border border-[var(--border-glow)]">
              <SettingsIcon className="w-5 h-5 text-[var(--accent-primary)]" />
            </div>
            Configuration & Engines
          </h1>
          <p className="text-[var(--text-secondary)] mt-1 text-xs">Manage executable paths, AI integrations, and tool behavior.</p>
        </div>
        <button 
          onClick={handleSave}
          disabled={saving}
          className="flex items-center gap-2 bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] text-white px-5 py-2 rounded-xl transition-all font-semibold text-xs disabled:opacity-50 shadow-md shadow-[var(--accent-glow)] cursor-pointer"
        >
          <Save className="w-3.5 h-3.5" />
          {saving ? 'Saving...' : 'Save Configuration'}
        </button>
      </div>

      {/* Engines Banner */}
      <div className="flex items-center justify-between p-4 rounded-2xl bg-gradient-to-r from-emerald-500/10 via-[var(--accent-primary)]/10 to-transparent border border-[var(--border-glow)]">
        <div className="flex items-center gap-3.5">
          <div className="p-2.5 rounded-xl bg-[var(--accent-primary)]/20 border border-[var(--border-glow)]">
            <Cpu className="w-5 h-5 text-[var(--accent-primary)]" />
          </div>
          <div>
            <div className="text-sm font-bold text-[var(--text-primary)]">Automated Security Engine Management</div>
            <div className="text-xs text-[var(--text-secondary)]">Want to 1-click update or auto-download Nuclei, Wapiti, Katana, HTTPX, or Subfinder?</div>
          </div>
        </div>
        <button
          onClick={() => setShowToolsHub(true)}
          className="flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-xl bg-[var(--accent-primary)] text-white hover:bg-[var(--accent-hover)] shadow-sm transition-all cursor-pointer"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>Open Engines & Tools Hub</span>
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column */}
        <div className="lg:col-span-8 space-y-6">
          <div className="theme-card p-5 rounded-2xl relative overflow-hidden">
            <div className="absolute top-0 left-0 w-1 h-full bg-rose-500"></div>
            <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] mb-4 flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-rose-400" />
              Core Vulnerability Scanners
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <InputField label="Nuclei Binary" value={nucleiPath} onChange={setNucleiPath} placeholder="nuclei" icon={TerminalSquare} hint="Defaults to auto-downloaded AppData/bin" />
              <InputField label="Nuclei Templates" value={nucleiTemplatesPath} onChange={setNucleiTemplatesPath} placeholder="~/nuclei-templates" icon={Database} hint="Auto-updated via -update-templates" />
              <InputField label="Wapiti Binary" value={wapitiPath} onChange={setWapitiPath} placeholder="wapiti" icon={TerminalSquare} hint="Upgraded via pip" />
              <InputField label="OWASP ZAP" value={zapPath} onChange={setZapPath} placeholder="zap.bat" icon={TerminalSquare} />
              <InputField label="WPScan API Token" value={wpscanApiToken} onChange={setWpscanApiToken} placeholder="API Token (Optional)" icon={Key} hint="Optional API Token for vulnerability database" />
            </div>
          </div>

          <div className="theme-card p-5 rounded-2xl relative overflow-hidden">
            <div className="absolute top-0 left-0 w-1 h-full bg-[var(--accent-primary)]"></div>
            <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] mb-4 flex items-center gap-2">
              <Network className="w-4 h-4 text-[var(--accent-primary)]" />
              ProjectDiscovery & Recon Suite
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <InputField label="Subfinder" value={subfinderPath} onChange={setSubfinderPath} placeholder="subfinder" icon={Globe} />
              <InputField label="Httpx" value={httpxPath} onChange={setHttpxPath} placeholder="httpx" icon={Globe} />
              <InputField label="Katana" value={katanaPath} onChange={setKatanaPath} placeholder="katana" icon={Globe} />
              <InputField label="Naabu" value={naabuPath} onChange={setNaabuPath} placeholder="naabu" icon={Network} />
              <InputField label="DNSx" value={dnsxPath} onChange={setDnsxPath} placeholder="dnsx" icon={Globe} />
              <InputField label="TLSx" value={tlsxPath} onChange={setTlsxPath} placeholder="tlsx" icon={Key} />
              <InputField label="Alterx" value={alterxPath} onChange={setAlterxPath} placeholder="alterx" icon={Wrench} />
              <InputField label="Nmap" value={nmapPath} onChange={setNmapPath} placeholder="nmap" icon={Cpu} />
            </div>
          </div>

          <div className="theme-card p-5 rounded-2xl relative overflow-hidden">
            <div className="absolute top-0 left-0 w-1 h-full bg-sky-500"></div>
            <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] mb-4 flex items-center gap-2">
              <Network className="w-4 h-4 text-sky-400" />
              Network Proxy &amp; Custom CA
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mb-4 leading-relaxed">
              Routed through the environment of every scanner child process. Engines that honor HTTP_PROXY,
              HTTPS_PROXY, NO_PROXY, or CA bundle variables (Go, Python requests, Node, curl, Git) pick these up automatically.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <InputField
                label="Proxy URL"
                value={proxyUrl}
                onChange={setProxyUrl}
                placeholder="http://127.0.0.1:8080"
                icon={Network}
                hint="http://, https://, socks5://, or socks5h://. Leave empty to use the system environment."
              />
              <InputField
                label="Proxy Bypass (NO_PROXY)"
                value={proxyBypass}
                onChange={setProxyBypass}
                placeholder="127.0.0.1,localhost,.internal"
                icon={Globe}
                hint="Comma-separated hosts that skip the proxy."
              />
              <InputField
                label="Proxy Username"
                value={proxyUsername}
                onChange={setProxyUsername}
                placeholder="Optional"
                icon={Key}
                hint="Credentials are supplied separately so the URL stays credential-free."
              />
              <div className="flex flex-col space-y-1.5">
                <label className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-2">
                  <Key className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                  Proxy Password
                </label>
                <input
                  type="password"
                  value={proxyPassword}
                  onChange={(e) => setProxyPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full bg-[var(--bg-app)] border border-[var(--border-card)] rounded-xl px-3.5 py-2 text-[var(--text-primary)] font-mono text-xs focus:outline-none focus:border-[var(--accent-primary)]"
                />
                <p className="text-[11px] text-[var(--text-muted)]">Encrypted at rest and never sent to the renderer.</p>
              </div>
              <div className="sm:col-span-2">
                <InputField
                  label="Custom CA Bundle (.pem / .crt)"
                  value={customCaPath}
                  onChange={setCustomCaPath}
                  placeholder="C:\certs\corp-root.pem"
                  icon={ShieldAlert}
                  hint="Exported as SSL_CERT_FILE, REQUESTS_CA_BUNDLE, CURL_CA_BUNDLE, NODE_EXTRA_CA_CERTS, and GIT_SSL_CAINFO when the file exists."
                />
              </div>
            </div>
          </div>

          <div className="theme-card p-5 rounded-2xl relative overflow-hidden">
            <div className="absolute top-0 left-0 w-1 h-full bg-violet-500"></div>
            <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] mb-4 flex items-center gap-2">
              <Activity className="w-4 h-4 text-violet-400" />
              Notifications &amp; Completion Webhooks
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mb-4 leading-relaxed">
              Get a desktop notification and/or POST a JSON summary whenever a scan reaches a terminal state.
              Webhook requests are signed with HMAC-SHA256 in the <span className="font-mono">X-Recon-Signature</span> header when a secret is set.
            </p>

            <label className="flex items-start gap-2.5 cursor-pointer select-none mb-4">
              <input
                type="checkbox"
                checked={desktopNotifications}
                onChange={(e) => setDesktopNotifications(e.target.checked)}
                className="mt-0.5 rounded border-[var(--border-card)] text-[var(--accent-primary)] focus:ring-[var(--accent-primary)] bg-[var(--bg-app)]"
              />
              <div>
                <span className="text-xs font-semibold text-[var(--text-primary)] block">Desktop notifications</span>
                <span className="text-[11px] text-[var(--text-muted)] block mt-0.5">Show a native notification when a scan finishes.</span>
              </div>
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <InputField
                label="Completion Webhook URL"
                value={webhookUrl}
                onChange={setWebhookUrl}
                placeholder="https://hooks.example.com/recon"
                icon={Activity}
                hint="Leave empty to disable webhooks. http and https only."
              />
              <div className="flex flex-col space-y-1.5">
                <label className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-2">
                  <Key className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                  Webhook Signing Secret
                </label>
                <input
                  type="password"
                  value={webhookSecret}
                  onChange={(e) => setWebhookSecret(e.target.value)}
                  placeholder="Optional HMAC secret"
                  className="w-full bg-[var(--bg-app)] border border-[var(--border-card)] rounded-xl px-3.5 py-2 text-[var(--text-primary)] font-mono text-xs focus:outline-none focus:border-[var(--accent-primary)]"
                />
                <p className="text-[11px] text-[var(--text-muted)]">Encrypted at rest. Used to sign the raw request body.</p>
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between gap-3">
              <div className="min-h-[1.25rem]">
                {webhookNotice && (
                  <span className={`text-[11px] font-mono ${webhookNotice.kind === 'ok' ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {webhookNotice.text}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={handleTestWebhook}
                disabled={webhookBusy || !webhookUrl.trim()}
                className="px-3.5 py-1.5 rounded-lg bg-violet-500/10 hover:bg-violet-500/20 text-violet-300 border border-violet-500/25 text-xs font-mono font-medium flex items-center gap-1.5 transition-colors shrink-0 disabled:opacity-50 cursor-pointer"
              >
                <Activity className={`w-3 h-3 ${webhookBusy ? 'animate-pulse' : ''}`} />
                <span>{webhookBusy ? 'Sending...' : 'Send test webhook'}</span>
              </button>
            </div>
          </div>

          <div className="theme-card p-5 rounded-2xl relative overflow-hidden">
            <div className="absolute top-0 left-0 w-1 h-full bg-emerald-500"></div>
            <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] mb-4 flex items-center gap-2">
              <Database className="w-4 h-4 text-emerald-400" />
              Fuzzing & Wordlists
            </h2>
            <div className="grid grid-cols-1 gap-4">
              <InputField label="FFUF Binary" value={ffufPath} onChange={setFfufPath} placeholder="ffuf" icon={TerminalSquare} />
              <InputField 
                label="Global Wordlist Path" 
                value={wordlistPath} 
                onChange={setWordlistPath} 
                placeholder="C:\SecLists\Discovery\Web-Content\common.txt" 
                icon={Database} 
                hint="Used as default for FFUF directory enumeration. The bundled list is used when this path is empty or invalid." 
              />
            </div>
            <WordlistManager activePath={wordlistPath} onActivePathChange={setWordlistPath} />
          </div>

          <div className="theme-card p-5 rounded-2xl relative overflow-hidden">
            <div className="absolute top-0 left-0 w-1 h-full bg-amber-500"></div>
            <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] mb-4 flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-400" />
              Commercial Desktop Integrations
            </h2>
            <div className="grid grid-cols-1 gap-4">
              <InputField label="HCL AppScan (AppScanCMD.exe)" value={appscanPath} onChange={setAppscanPath} placeholder="C:\...\AppScanCMD.exe" icon={TerminalSquare} />
              <InputField label="Invicti Netsparker (Netsparker.exe)" value={netsparkerPath} onChange={setNetsparkerPath} placeholder="C:\...\Netsparker.exe" icon={TerminalSquare} />
              <InputField label="Acunetix Docker API URL" value={acunetixUrl} onChange={setAcunetixUrl} placeholder="https://127.0.0.1:13443" icon={Globe} hint="Default Docker mapping is 13443" />
              <div className="grid grid-cols-2 gap-4">
                <InputField label="Acunetix Email" value={acunetixEmail} onChange={setAcunetixEmail} placeholder="admin@admin.com" icon={Globe} />
                <div className="flex flex-col space-y-1.5">
                  <label className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-2">
                    <Key className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                    Acunetix Password
                  </label>
                  <input 
                    type="password" 
                    value={acunetixPassword} 
                    onChange={(e) => setAcunetixPassword(e.target.value)} 
                    placeholder="••••••••" 
                    className="w-full bg-[var(--bg-app)] border border-[var(--border-card)] rounded-xl px-3.5 py-2 text-[var(--text-primary)] font-mono text-xs focus:outline-none focus:border-[var(--accent-primary)]"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Docker & Container Engine Orchestration */}
          <div className="theme-card p-5 rounded-2xl relative overflow-hidden">
            <div className={`absolute top-0 left-0 w-1 h-full ${dockerStatus?.running ? 'bg-emerald-500' : 'bg-sky-500'}`}></div>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
                <Box className="w-4 h-4 text-sky-400" />
                Docker Desktop & Container Engines
              </h2>
              {dockerStatus ? (
                <span className={`inline-flex items-center gap-1.5 text-[10px] font-mono px-2 py-0.5 rounded-full border font-semibold ${
                  dockerStatus.running
                    ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/25'
                    : 'bg-amber-500/10 text-amber-400 border-amber-500/25'
                }`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${dockerStatus.running ? 'bg-emerald-400' : 'bg-amber-400'}`}></span>
                  {dockerStatus.running ? `Online (v${dockerStatus.version || 'Daemon'})` : 'Offline / Stopped'}
                </span>
              ) : (
                <span className="text-[10px] font-mono text-[var(--text-muted)]">Checking...</span>
              )}
            </div>

            <p className="text-xs text-[var(--text-secondary)] mb-4 leading-relaxed">
              Required for containerized engines (<span className="text-[var(--accent-primary)] font-mono font-medium">WPScan</span>, <span className="text-[var(--accent-primary)] font-mono font-medium">Nikto Docker</span>, <span className="text-[var(--accent-primary)] font-mono font-medium">Semgrep SAST</span>, <span className="text-[var(--accent-primary)] font-mono font-medium">OSV-Scanner</span>).
              ReconApp automatically detects and launches Docker Desktop in the background when a containerized scan begins.
            </p>

            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-[var(--bg-app)] border border-[var(--border-card)]">
              <div className="space-y-0.5">
                <div className="text-[11px] font-mono font-bold text-[var(--text-primary)]">
                  {dockerStatus?.desktopExecutable || 'Docker Desktop (Default Path)'}
                </div>
                <div className="text-[10px] text-[var(--text-muted)]">
                  {dockerStatus?.running ? 'Docker engine is active and ready for container execution.' : 'Engine offline. You can auto-start now or let scans start it automatically.'}
                </div>
              </div>

              {!dockerStatus?.running && (
                <button
                  type="button"
                  onClick={handleStartDocker}
                  disabled={startingDocker}
                  className="px-3.5 py-1.5 rounded-lg bg-sky-500/10 hover:bg-sky-500/20 text-sky-400 border border-sky-500/25 text-xs font-mono font-medium flex items-center gap-1.5 transition-colors shrink-0 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${startingDocker ? 'animate-spin' : ''}`} />
                  <span>{startingDocker ? 'Starting Docker...' : 'Start Docker Desktop'}</span>
                </button>
              )}
            </div>
          </div>

          <div className="theme-card p-5 rounded-2xl relative overflow-hidden">
            <div className="absolute top-0 left-0 w-1 h-full bg-sky-500"></div>
            <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] mb-4 flex items-center gap-2">
              <FileText className="w-4 h-4 text-sky-400" />
              Report Branding
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mb-4 leading-relaxed">
              Shown on HTML, PDF, Markdown, and JSON exports. CSV stays a flat machine-readable table without branding rows.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <InputField
                label="Prepared By / Company"
                value={reportBrandName}
                onChange={setReportBrandName}
                placeholder="Acme Security Team"
                icon={FileText}
                hint="Max 120 characters; rendered as escaped text"
              />
              <InputField
                label="Classification Banner"
                value={reportBrandClassification}
                onChange={setReportBrandClassification}
                placeholder="CONFIDENTIAL"
                icon={ShieldAlert}
                hint="Optional label such as INTERNAL or CLIENT CONFIDENTIAL"
              />
            </div>
          </div>

          <div className="theme-card p-5 rounded-2xl relative overflow-hidden">
            <div className="absolute top-0 left-0 w-1 h-full bg-cyan-500"></div>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-cyan-400" />
                Storage &amp; Artifact Retention
              </h2>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-cyan-500/10 text-cyan-400 border border-cyan-500/25 font-semibold">
                {storageUsage ? `${formatBytes(storageUsage.totalBytes)} used` : 'Calculating...'}
              </span>
            </div>

            <p className="text-xs text-[var(--text-secondary)] mb-4 leading-relaxed">
              Raw engine artifacts (ZAP sessions, caches, intermediate logs) are pruned automatically on startup and on demand.
              Scan metadata, findings, reports, endpoints, and AI analyses are always preserved.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <InputField
                label="Retention Window (days)"
                value={retentionDays}
                onChange={setRetentionDays}
                placeholder="30"
                icon={Database}
                hint="0 disables age-based pruning"
              />
              <InputField
                label="Max Artifact Storage (MB)"
                value={retentionMaxMb}
                onChange={setRetentionMaxMb}
                placeholder="2048"
                icon={HardDrive}
                hint="0 disables the storage budget"
              />
            </div>

            <div className="mt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-[var(--bg-app)] border border-[var(--border-card)]">
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={requireToolChecksum}
                  onChange={(e) => setRequireToolChecksum(e.target.checked)}
                  className="mt-0.5 rounded border-[var(--border-card)] text-[var(--accent-primary)] focus:ring-[var(--accent-primary)] bg-[var(--bg-app)]"
                />
                <div>
                  <span className="text-xs font-semibold text-[var(--text-primary)] block">Require verified tool checksums</span>
                  <span className="text-[11px] text-[var(--text-muted)] block mt-0.5">
                    Refuse tool downloads without a GitHub digest or pinned checksum.
                  </span>
                </div>
              </label>
              <button
                type="button"
                onClick={handleCleanup}
                disabled={cleaning}
                className="px-3.5 py-1.5 rounded-lg bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-400 border border-cyan-500/25 text-xs font-mono font-medium flex items-center gap-1.5 transition-colors shrink-0 disabled:opacity-50 cursor-pointer"
              >
                <Trash2 className={`w-3 h-3 ${cleaning ? 'animate-pulse' : ''}`} />
                <span>{cleaning ? 'Cleaning...' : 'Run cleanup now'}</span>
              </button>
            </div>

            <div className="mt-4 p-3.5 rounded-xl bg-[var(--bg-app)] border border-[var(--border-card)] space-y-3">
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={screenshotCapture}
                  onChange={(e) => setScreenshotCapture(e.target.checked)}
                  className="mt-0.5 rounded border-[var(--border-card)] text-[var(--accent-primary)] focus:ring-[var(--accent-primary)] bg-[var(--bg-app)]"
                />
                <div>
                  <span className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                    <Camera className="w-3.5 h-3.5 text-cyan-400" />
                    Capture screenshot evidence after scans
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)] block mt-0.5">
                    Renders in-scope GET pages from completed scans in a sandboxed offscreen window. Unauthenticated, so auth-gated pages will show login screens. Destructive paths (logout/delete/revoke) are skipped.
                  </span>
                </div>
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                <InputField
                  label="Max captures per scan"
                  value={screenshotMaxCount}
                  onChange={setScreenshotMaxCount}
                  placeholder="3"
                  icon={Camera}
                  hint="Between 1 and 10"
                />
                <InputField
                  label="Per-page timeout (ms)"
                  value={screenshotTimeoutMs}
                  onChange={setScreenshotTimeoutMs}
                  placeholder="15000"
                  icon={Activity}
                  hint="Between 5000 and 60000"
                />
              </div>
            </div>

            {cleanupResult && (
              <div className={`mt-3 p-2.5 rounded-xl text-xs border ${
                cleanupResult.overBudget
                  ? 'bg-amber-500/10 border-amber-500/20 text-amber-400'
                  : 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400'
              }`}>
                Removed {cleanupResult.removedFiles} file(s) from {cleanupResult.scansPruned} scan(s), freed {formatBytes(cleanupResult.freedBytes)}.
                {' '}Current usage: {formatBytes(cleanupResult.totalBytes)}.
                {cleanupResult.overBudget && ' Still over budget because preserved reports exceed the limit.'}
              </div>
            )}

            {storageUsage && storageUsage.scans.length > 0 && (
              <div className="mt-3 space-y-1">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">Largest scan directories</div>
                {storageUsage.scans.slice(0, 4).map(scan => (
                  <div key={scan.scanId} className="flex items-center justify-between text-[11px] font-mono text-[var(--text-secondary)]">
                    <span className="truncate">{scan.scanId}</span>
                    <span className="text-[var(--text-muted)]">{formatBytes(scan.bytes)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="theme-card p-5 rounded-2xl relative overflow-hidden">
            <div className="absolute top-0 left-0 w-1 h-full bg-amber-500"></div>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
                <Archive className="w-4 h-4 text-amber-400" />
                Database Backups
              </h2>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/25 font-semibold">
                {backups.length} restore point{backups.length === 1 ? '' : 's'}
              </span>
            </div>

            <p className="text-xs text-[var(--text-secondary)] mb-4 leading-relaxed">
              Backups use the SQLite online backup API and are verified with an integrity check before restore.
              Every restore first creates a safety backup of the current database.
            </p>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-[var(--bg-app)] border border-[var(--border-card)]">
              <div className="text-[11px] text-[var(--text-muted)]">
                Restore replaces all current scans, findings, triage decisions, and settings data.
                Active scans must be stopped first.
              </div>
              <button
                type="button"
                onClick={handleCreateBackup}
                disabled={backupBusy}
                className="px-3.5 py-1.5 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 border border-amber-500/25 text-xs font-mono font-medium flex items-center gap-1.5 transition-colors shrink-0 disabled:opacity-50 cursor-pointer"
              >
                <Database className={`w-3 h-3 ${backupBusy ? 'animate-pulse' : ''}`} />
                <span>{backupBusy ? 'Working...' : 'Create backup'}</span>
              </button>
            </div>

            {backupNotice && (
              <div className={`mt-3 p-2.5 rounded-xl text-xs border ${
                backupNotice.kind === 'success'
                  ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400'
                  : 'bg-red-500/10 border-red-500/20 text-red-400'
              }`}>
                {backupNotice.message}
              </div>
            )}

            {backups.length === 0 ? (
              <p className="mt-3 text-[11px] text-[var(--text-muted)]">No backups yet. Create one before risky maintenance work.</p>
            ) : (
              <div className="mt-3 space-y-2">
                {backups.slice(0, 6).map(backup => (
                  <div key={backup.filename} className="p-2.5 rounded-xl bg-[var(--bg-app)] border border-[var(--border-card)]">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[11px] font-mono font-semibold text-[var(--text-primary)] truncate" title={backup.filename}>
                          {backup.filename}
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          {new Date(backup.createdAt).toLocaleString()} · {formatBytes(backup.sizeBytes)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setBackupNotice(null);
                          setRestoreTarget(restoreTarget === backup.filename ? null : backup.filename);
                        }}
                        disabled={backupBusy}
                        className="px-2.5 py-1 rounded-lg bg-[var(--bg-app)] hover:bg-amber-500/10 text-[var(--text-secondary)] hover:text-amber-400 border border-[var(--border-card)] text-[11px] font-mono flex items-center gap-1.5 transition-colors shrink-0 disabled:opacity-50 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Restore
                      </button>
                    </div>

                    {restoreTarget === backup.filename && (
                      <div className="mt-2.5 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/25">
                        <div className="flex items-start gap-2 text-[11px] text-amber-400">
                          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                          <span>
                            Replace the live database with this backup? A safety backup is created automatically,
                            and the application reloads after restore.
                          </span>
                        </div>
                        <div className="mt-2 flex items-center gap-2 justify-end">
                          <button
                            type="button"
                            onClick={() => setRestoreTarget(null)}
                            disabled={backupBusy}
                            className="px-2.5 py-1 rounded-lg text-[11px] font-mono text-[var(--text-secondary)] border border-[var(--border-card)] hover:bg-[var(--bg-app)] disabled:opacity-50 cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRestoreBackup(backup.filename)}
                            disabled={backupBusy}
                            className="px-2.5 py-1 rounded-lg text-[11px] font-mono font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/40 hover:bg-amber-500/30 disabled:opacity-50 cursor-pointer"
                          >
                            {backupBusy ? 'Restoring...' : 'Confirm restore'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="theme-card p-5 rounded-2xl relative overflow-hidden">
            <div className="absolute top-0 left-0 w-1 h-full bg-indigo-500"></div>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-indigo-400" />
                Application Updates &amp; Build Integrity
              </h2>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-400 border border-indigo-500/25 font-semibold">
                {buildInfo ? `v${buildInfo.version}` : 'Detecting...'}
              </span>
            </div>

            <p className="text-xs text-[var(--text-secondary)] mb-4 leading-relaxed">
              Update checks are manual and check-only. ReconApp never downloads or executes installers in the background.
              Downloads stay in the operator-controlled release channel and must be verified before execution.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3 rounded-xl bg-[var(--bg-app)] border border-[var(--border-card)]">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">Build Mode</div>
                <div className="text-xs font-bold text-[var(--text-primary)] mt-0.5">
                  {buildInfo ? (buildInfo.packaged ? 'Packaged release' : 'Development build') : 'Detecting...'}
                </div>
                <div className="text-[10px] font-mono text-[var(--text-muted)]">
                  {buildInfo ? `${buildInfo.platform}/${buildInfo.arch}` : '—'}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[var(--bg-app)] border border-[var(--border-card)]">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">Code Signature</div>
                <div className={`text-xs font-bold mt-0.5 ${
                  buildInfo?.signature.status === 'SIGNED'
                    ? 'text-emerald-400'
                    : buildInfo?.signature.status === 'UNSIGNED'
                      ? 'text-amber-400'
                      : 'text-[var(--text-primary)]'
                }`}>
                  {buildInfo?.signature.status === 'SIGNED'
                    ? 'Signed'
                    : buildInfo?.signature.status === 'UNSIGNED'
                      ? 'Unsigned'
                      : buildInfo?.signature.status === 'UNKNOWN'
                        ? 'Unverified'
                        : 'Not applicable'}
                </div>
                <div className="text-[10px] text-[var(--text-muted)] leading-snug line-clamp-2" title={buildInfo?.signature.detail}>
                  {buildInfo?.signature.signer || buildInfo?.signature.detail || 'Not checked yet.'}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[var(--bg-app)] border border-[var(--border-card)]">
                <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">Update Policy</div>
                <div className="text-xs font-bold text-[var(--text-primary)] mt-0.5">Check-only</div>
                <div className="text-[10px] text-[var(--text-muted)]">No silent download or install</div>
              </div>
            </div>

            {buildInfo?.signature.status === 'UNSIGNED' && (
              <div className="mt-4 p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-400 flex items-start gap-2">
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <span>
                  This executable is unsigned. Do not present it as signed or enterprise-ready; publish SHA-256 checksums with every build.
                </span>
              </div>
            )}

            <div className="mt-4">
              <InputField
                label="Update Feed URL"
                value={updateFeedUrl}
                onChange={setUpdateFeedUrl}
                placeholder="https://updates.example.com/recon-app/latest.yml"
                icon={Globe}
                hint="Point to latest.yml directly or to its directory. http/https only; query tokens are not logged."
              />
            </div>

            <div className="mt-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-[10px] text-[var(--text-muted)] min-w-0">
                <span className="uppercase tracking-wider font-semibold">Configured feed:</span>{' '}
                <span className="font-mono break-all">{buildInfo?.updateFeed.displayUrl || 'not configured'}</span>
              </div>
              <button
                type="button"
                onClick={handleCheckUpdates}
                disabled={checkingUpdates || !updateFeedUrl.trim()}
                className="px-3.5 py-1.5 rounded-lg bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-300 border border-indigo-500/25 text-xs font-mono font-medium flex items-center gap-1.5 transition-colors shrink-0 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${checkingUpdates ? 'animate-spin' : ''}`} />
                <span>{checkingUpdates ? 'Checking...' : 'Check for updates'}</span>
              </button>
            </div>

            {updateResult && (
              <div className={`mt-4 p-3 rounded-xl border text-xs ${
                updateResult.status === 'UP_TO_DATE'
                  ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400'
                  : updateResult.status === 'UPDATE_AVAILABLE'
                    ? 'bg-sky-500/10 border-sky-500/25 text-sky-300'
                    : updateResult.status === 'NOT_CONFIGURED'
                      ? 'bg-amber-500/10 border-amber-500/25 text-amber-400'
                      : 'bg-rose-500/10 border-rose-500/20 text-rose-400'
              }`}>
                {updateResult.status === 'UP_TO_DATE' && (
                  <div className="flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>
                      No newer release. Installed v{updateResult.currentVersion}, feed reports v{updateResult.latestVersion || updateResult.currentVersion}.
                    </span>
                  </div>
                )}

                {updateResult.status === 'UPDATE_AVAILABLE' && (
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="font-semibold flex items-center gap-1.5">
                        <Download className="w-3.5 h-3.5 shrink-0" />
                        Update available: v{updateResult.latestVersion}
                      </div>
                      <div className="text-[11px] opacity-80">
                        Installed v{updateResult.currentVersion}
                        {updateResult.releaseDate ? ` · published ${updateResult.releaseDate}` : ''}
                        {typeof updateResult.size === 'number' ? ` · ${formatBytes(updateResult.size)}` : ''}
                      </div>
                      {updateResult.sha512 && (
                        <div className="text-[10px] font-mono break-all opacity-80" title={updateResult.sha512}>
                          SHA-512: {updateResult.sha512.slice(0, 32)}...
                        </div>
                      )}
                      {!updateResult.downloadUrl && (
                        <div className="text-[11px] opacity-80">The feed did not publish a downloadable installer path.</div>
                      )}
                    </div>
                    {updateResult.downloadUrl && (
                      <button
                        type="button"
                        onClick={() => { void window.api?.openExternal?.(updateResult.downloadUrl!); }}
                        className="px-3 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 text-[11px] font-mono font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
                      >
                        <Download className="w-3 h-3" />
                        Open download
                      </button>
                    )}
                  </div>
                )}

                {updateResult.status === 'FEED_UNAVAILABLE' && (
                  <div className="flex items-start gap-2">
                    <XCircle className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>Update check failed: {updateResult.error || 'feed unavailable.'} No changes were made to this installation.</span>
                  </div>
                )}

                {updateResult.status === 'NOT_CONFIGURED' && (
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                    <span>Set an update feed URL before checking for releases.</span>
                  </div>
                )}

                <div className="mt-2 text-[10px] opacity-70">
                  Checked {Number.isNaN(new Date(updateResult.checkedAt).getTime())
                    ? updateResult.checkedAt
                    : new Date(updateResult.checkedAt).toLocaleString()}.
                  {' '}Verify the SHA-512 and installer signature before running a downloaded file.
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: AI Integration */}
        <div className="lg:col-span-4 space-y-6">
          <div className="theme-card p-5 rounded-2xl relative overflow-hidden">
            <div className="absolute top-0 left-0 w-1 h-full bg-purple-500"></div>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-purple-400" />
                AI Security Suite
              </h2>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-purple-500/10 text-purple-400 border border-purple-500/20 font-semibold">
                {aiProvider === 'ollama' ? 'Local Engine' : 'Cloud Provider'}
              </span>
            </div>

            <div className="space-y-4">
              {/* Security Policy */}
              <div className="flex flex-col space-y-1.5">
                <label className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  Data Privacy Policy
                </label>
                <select
                  value={aiPolicy}
                  onChange={(e) => setAiPolicy(e.target.value as any)}
                  className="w-full bg-[var(--bg-app)] border border-[var(--border-card)] rounded-xl px-3.5 py-2 text-[var(--text-primary)] text-xs font-medium focus:outline-none focus:border-[var(--accent-primary)] cursor-pointer"
                >
                  <option value="local-only">🛡️ Local-Only (Air-Gapped 127.0.0.1 / Blocks Remote)</option>
                  <option value="hybrid">⚖️ Hybrid (Local & Tailnet Mesh Allowed, Cloud Optional)</option>
                  <option value="cloud-allowed">🌐 Cloud Allowed</option>
                </select>
                <p className="text-[11px] text-[var(--text-muted)]">
                  {aiPolicy === 'local-only' 
                    ? 'Guarantees scan findings never leave localhost (127.0.0.1).'
                    : 'Permits advisory queries to local endpoints, private Tailscale mesh nodes, or cloud.'}
                </p>
              </div>

              {/* Provider */}
              <div className="flex flex-col space-y-1.5">
                <label className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                  AI Provider Engine
                </label>
                <select
                  value={aiProvider}
                  onChange={(e) => {
                    const p = e.target.value;
                    setAiProvider(p);
                    setConnectionStatus(null);
                    if (p === 'ollama') fetchOllamaModels();
                  }}
                  className="w-full bg-[var(--bg-app)] border border-[var(--border-card)] rounded-xl px-3.5 py-2 text-[var(--text-primary)] text-xs font-medium focus:outline-none focus:border-[var(--accent-primary)] cursor-pointer"
                >
                  <option value="ollama">Ollama (Local / Tailnet Mesh / Privacy-First)</option>
                  <option value="openai" disabled={aiPolicy === 'local-only'}>OpenAI (Cloud GPT-4o)</option>
                  <option value="gemini" disabled={aiPolicy === 'local-only'}>Google Gemini (Cloud)</option>
                  <option value="anthropic" disabled={aiPolicy === 'local-only'}>Anthropic Claude (Cloud)</option>
                </select>
              </div>

              {aiProvider === 'ollama' && (
                <>
                  <div className="space-y-2">
                    <InputField 
                      label="Ollama Base URL" 
                      value={aiBaseUrl} 
                      onChange={(val) => { setAiBaseUrl(val); setConnectionStatus(null); }} 
                      placeholder="http://127.0.0.1:11434" 
                      icon={Globe} 
                      hint="Default is http://127.0.0.1:11434 or your Tailscale node"
                    />

                    {/* Quick Endpoint Presets */}
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <span className="text-[10px] text-[var(--text-muted)] font-medium">Quick Endpoints:</span>
                      <button
                        type="button"
                        onClick={() => {
                          const url = 'http://127.0.0.1:11434';
                          setAiBaseUrl(url);
                          setConnectionStatus(null);
                          fetchOllamaModels(url);
                        }}
                        className={`text-[10px] px-2.5 py-1 rounded-lg border font-mono transition-all cursor-pointer flex items-center gap-1 ${
                          aiBaseUrl.includes('127.0.0.1') || aiBaseUrl.includes('localhost')
                            ? 'bg-blue-500/15 border-blue-500/40 text-blue-400 font-semibold'
                            : 'bg-[var(--bg-app)] border-[var(--border-card)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:border-[var(--border-glow)]'
                        }`}
                      >
                        💻 Localhost
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const url = 'http://100.92.187.39:11434';
                          setAiBaseUrl(url);
                          setConnectionStatus(null);
                          if (aiPolicy === 'local-only') setAiPolicy('hybrid');
                          fetchOllamaModels(url);
                          if (!aiModel || aiModel === 'qwen2.5:7b') {
                            setAiModel('recon-analyst:latest');
                          }
                        }}
                        className={`text-[10px] px-2.5 py-1 rounded-lg border font-mono transition-all cursor-pointer flex items-center gap-1 ${
                          aiBaseUrl.includes('100.92.187.39')
                            ? 'bg-purple-500/15 border-purple-500/40 text-purple-400 font-semibold shadow-sm'
                            : 'bg-[var(--bg-app)] border-[var(--border-card)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:border-purple-500/30'
                        }`}
                      >
                        ⚡ Tailscale (DESKTOP-JS9PFAR)
                      </button>
                      {aiBaseUrl.includes('100.92.187.39') && (
                        <button
                          type="button"
                          onClick={() => window.api?.openExternal?.('http://100.92.187.39:11435')}
                          className="text-[10px] px-2.5 py-1 rounded-lg border font-mono transition-all cursor-pointer flex items-center gap-1 bg-emerald-500/15 border-emerald-500/40 text-emerald-400 hover:bg-emerald-500/25"
                          title="Open Ollama Web Management Portal (:11435) in default browser"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>Web Portal (:11435)</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Model Selector with Auto-Discovery */}
                  <div className="flex flex-col space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)] flex items-center gap-1.5">
                        <Bot className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                        Active Model
                      </label>
                      <button
                        type="button"
                        onClick={() => fetchOllamaModels()}
                        disabled={loadingModels}
                        className="text-[11px] text-[var(--accent-primary)] hover:underline flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3 h-3 ${loadingModels ? 'animate-spin' : ''}`} />
                        Refresh Models
                      </button>
                    </div>

                    {availableModels.length > 0 ? (
                      <select
                        value={aiModel}
                        onChange={(e) => setAiModel(e.target.value)}
                        className="w-full bg-[var(--bg-app)] border border-[var(--border-card)] rounded-xl px-3.5 py-2 text-[var(--text-primary)] font-mono text-xs focus:outline-none focus:border-[var(--accent-primary)] cursor-pointer"
                      >
                        {availableModels.map(m => (
                          <option key={m} value={m}>{m}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        value={aiModel}
                        onChange={(e) => setAiModel(e.target.value)}
                        placeholder="qwen2.5:7b"
                        className="w-full bg-[var(--bg-app)] border border-[var(--border-card)] rounded-xl px-3.5 py-2 text-[var(--text-primary)] font-mono text-xs focus:outline-none focus:border-[var(--accent-primary)]"
                      />
                    )}
                    <p className="text-[11px] text-[var(--text-muted)]">
                      {availableModels.length > 0 
                        ? `${availableModels.length} models detected in local Ollama daemon.`
                        : 'Installed models (e.g. qwen2.5:7b, sast-qwen) or click Refresh.'}
                    </p>
                  </div>
                </>
              )}

              {aiProvider !== 'ollama' && (
                <InputField 
                  label="API Key" 
                  value={aiApiKey} 
                  onChange={setAiApiKey} 
                  placeholder="sk-..." 
                  icon={Key} 
                  hint="Stored locally in encrypted app configuration" 
                />
              )}

              {/* RAG-Lite Structured Findings Toggle */}
              <div className="pt-2 border-t border-[var(--border-card)]">
                <label className="flex items-start gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={aiUseStructuredFindings}
                    onChange={(e) => setAiUseStructuredFindings(e.target.checked)}
                    className="mt-0.5 rounded border-[var(--border-card)] text-[var(--accent-primary)] focus:ring-[var(--accent-primary)] bg-[var(--bg-app)]"
                  />
                  <div>
                    <span className="text-xs font-semibold text-[var(--text-primary)] block">
                      Structured Findings Context (RAG-lite)
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)] block mt-0.5">
                      Synthesizes high-fidelity SQLite findings and attack surface endpoints instead of raw terminal noise.
                    </span>
                  </div>
                </label>
              </div>

              {/* Connection Diagnostics Button & Pill */}
              <div className="pt-2">
                <button
                  type="button"
                  onClick={handleTestConnection}
                  disabled={testingConnection}
                  className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-xl bg-[var(--bg-app)] hover:bg-[var(--accent-primary)]/10 text-[var(--text-primary)] border border-[var(--border-card)] hover:border-[var(--accent-primary)] text-xs font-semibold transition-all cursor-pointer disabled:opacity-50"
                >
                  <Activity className={`w-3.5 h-3.5 text-[var(--accent-primary)] ${testingConnection ? 'animate-pulse' : ''}`} />
                  {testingConnection ? 'Testing Connection...' : `Test ${aiProvider.toUpperCase()} Connection`}
                </button>

                {connectionStatus && (
                  <div className={`mt-2 p-2.5 rounded-xl text-xs flex items-center gap-2 border ${
                    connectionStatus.success 
                      ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400' 
                      : 'bg-rose-500/10 border-rose-500/20 text-rose-400'
                  }`}>
                    {connectionStatus.success ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                    ) : (
                      <XCircle className="w-4 h-4 shrink-0 text-rose-400" />
                    )}
                    <div className="truncate">
                      <span className="font-semibold">{connectionStatus.message}</span>
                      {connectionStatus.latencyMs !== undefined && connectionStatus.latencyMs > 0 && (
                        <span className="ml-1 opacity-75">({connectionStatus.latencyMs}ms)</span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      <AuditTrailPanel />

      {showToolsHub && (
        <ToolsHubModal isOpen={showToolsHub} onClose={() => setShowToolsHub(false)} />
      )}
    </div>
  );
}
