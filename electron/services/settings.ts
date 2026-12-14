import fs from 'fs';
import path from 'path';
import os from 'os';
import { logger } from './logger';
import { safeStorage } from 'electron';

export const MASKED_SENTINEL = '••••••••';

export interface AppSettings {
  activePythonPath?: string;
  activePerlPath?: string;
  sqlmapScriptPath?: string;
  commixScriptPath?: string;
  sstimapScriptPath?: string;
  jwtToolScriptPath?: string;
  niktoScriptPath?: string;
  niktoRuntime?: 'perl' | 'docker';
  activeDockerPath?: string;
  niktoDockerImage?: string;
  syftPath: string;
  interactshPath: string;
  interactshServer?: string;
  interactshToken?: string;
  nucleiPath: string;
  wapitiPath: string;
  subfinderPath: string;
  httpxPath: string;
  nmapPath: string;
  zapPath: string;
  katanaPath: string;
  ffufPath: string;
  naabuPath: string;
  dnsxPath: string;
  tlsxPath: string;
  alterxPath: string;
  appscanPath: string;
  netsparkerPath: string;
  acunetixUrl: string;
  acunetixApiKey: string;
  acunetixEmail?: string;
  acunetixPassword?: string;
  acunetixProfileId: string;
  wordlistPath: string;
  aiProvider: string;
  aiBaseUrl: string;
  aiModel: string;
  aiPolicy: 'local-only' | 'hybrid' | 'cloud-allowed';
  aiApiKey: string;
  aiUseStructuredFindings?: boolean;
  nucleiTemplatesPath?: string;
  wpscanApiToken?: string;
  requireToolChecksum?: boolean;
  artifactRetentionDays?: number;
  artifactRetentionMaxMb?: number;
  proxyUrl: string;
  proxyUsername: string;
  proxyPassword: string;
  proxyBypass: string;
  customCaPath: string;
  desktopNotifications: boolean;
  webhookUrl: string;
  webhookSecret: string;
  screenshotCapture: boolean;
  screenshotMaxCount: number;
  screenshotTimeoutMs: number;
  reportBrandName: string;
  reportBrandClassification: string;
  updateFeedUrl: string;
}

export interface PublicAppSettings extends AppSettings {
  hasAiApiKey: boolean;
  hasAcunetixApiKey: boolean;
  hasAcunetixPassword: boolean;
  hasWpscanApiToken: boolean;
  hasInteractshToken: boolean;
  hasProxyPassword: boolean;
  hasWebhookSecret: boolean;
  isStorageEncrypted: boolean;
}

const DEFAULTS: AppSettings = {
  syftPath: 'syft',
  interactshPath: 'interactsh-client',
  interactshServer: '',
  interactshToken: '',
  nucleiPath: 'nuclei',
  wapitiPath: 'wapiti',
  subfinderPath: 'subfinder',
  httpxPath: 'httpx',
  nmapPath: 'nmap',
  zapPath: 'zap.bat',
  katanaPath: 'katana',
  ffufPath: 'ffuf',
  naabuPath: 'naabu',
  dnsxPath: 'dnsx',
  tlsxPath: 'tlsx',
  alterxPath: 'alterx',
  appscanPath: 'C:\\Program Files (x86)\\HCL\\AppScan Standard\\AppScanCMD.exe',
  netsparkerPath: 'C:\\Program Files (x86)\\Invicti Professional Edition\\Netsparker.exe',
  acunetixUrl: 'https://127.0.0.1:13443',
  acunetixApiKey: '',
  acunetixEmail: '',
  acunetixPassword: '',
  acunetixProfileId: '',
  wordlistPath: '',
  aiProvider: 'ollama',
  aiBaseUrl: 'http://127.0.0.1:11434',
  aiModel: 'qwen2.5:7b',
  aiPolicy: 'local-only',
  aiApiKey: '',
  aiUseStructuredFindings: true,
  wpscanApiToken: '',
  requireToolChecksum: false,
  artifactRetentionDays: 30,
  artifactRetentionMaxMb: 2048,
  proxyUrl: '',
  proxyUsername: '',
  proxyPassword: '',
  proxyBypass: '127.0.0.1,localhost',
  customCaPath: '',
  desktopNotifications: false,
  webhookUrl: '',
  webhookSecret: '',
  screenshotCapture: false,
  screenshotMaxCount: 3,
  screenshotTimeoutMs: 15_000,
  reportBrandName: '',
  reportBrandClassification: '',
  updateFeedUrl: '',
};

const SENSITIVE_FIELDS: (keyof AppSettings)[] = [
  'acunetixApiKey',
  'acunetixPassword',
  'aiApiKey',
  'wpscanApiToken',
  'interactshToken',
  'proxyPassword',
  'webhookSecret'
];

const OPTIONAL_SETTING_KEYS = [
  'activePythonPath',
  'activePerlPath',
  'sqlmapScriptPath',
  'commixScriptPath',
  'sstimapScriptPath',
  'jwtToolScriptPath',
  'niktoScriptPath',
  'niktoRuntime',
  'activeDockerPath',
  'niktoDockerImage',
  'nucleiTemplatesPath'
] as const;

const ALLOWED_SETTING_KEYS = new Set<string>([...Object.keys(DEFAULTS), ...OPTIONAL_SETTING_KEYS]);
const BOOLEAN_SETTING_KEYS = new Set<string>(['aiUseStructuredFindings', 'requireToolChecksum', 'desktopNotifications', 'screenshotCapture']);
const ENUM_SETTING_VALUES: Record<string, readonly string[]> = {
  aiPolicy: ['local-only', 'hybrid', 'cloud-allowed'],
  niktoRuntime: ['perl', 'docker']
};
const INTEGER_SETTING_RANGES: Record<string, readonly [number, number]> = {
  artifactRetentionDays: [0, 3650],
  artifactRetentionMaxMb: [0, 1_048_576],
  screenshotMaxCount: [1, 10],
  screenshotTimeoutMs: [5_000, 60_000]
};
const URL_SETTING_KEYS = new Set<string>(['acunetixUrl', 'aiBaseUrl', 'updateFeedUrl']);
const PROXY_URL_SETTING_KEYS = new Set<string>(['proxyUrl']);
const WEBHOOK_URL_SETTING_KEYS = new Set<string>(['webhookUrl']);
const PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks5:', 'socks5h:']);
const MAX_SETTING_TEXT_LENGTH = 4096;
const MAX_SETTING_SECRET_LENGTH = 16_384;

function hasControlCharacters(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Whitelist-based validation for renderer-supplied settings patches.
 * Unknown keys are rejected so the settings file cannot be used as arbitrary storage.
 */
export function validateSettingsPatch(raw: unknown): Partial<AppSettings> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Settings payload must be an object.');
  }

  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > 100) {
    throw new Error('Too many settings keys in a single update.');
  }

  const patch: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    if (!ALLOWED_SETTING_KEYS.has(key)) {
      throw new Error(`Unsupported setting key: ${key}`);
    }
    if (BOOLEAN_SETTING_KEYS.has(key)) {
      if (typeof value !== 'boolean') throw new Error(`Setting '${key}' must be a boolean.`);
      patch[key] = value;
      continue;
    }
    if (key in INTEGER_SETTING_RANGES) {
      const [min, max] = INTEGER_SETTING_RANGES[key];
      const numeric = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
      if (typeof numeric !== 'number' || !Number.isFinite(numeric) || !Number.isInteger(numeric)) {
        throw new Error(`Setting '${key}' must be an integer.`);
      }
      if (numeric < min || numeric > max) {
        throw new Error(`Setting '${key}' must be between ${min} and ${max}.`);
      }
      patch[key] = numeric;
      continue;
    }
    if (key in ENUM_SETTING_VALUES) {
      if (typeof value !== 'string' || !ENUM_SETTING_VALUES[key].includes(value)) {
        throw new Error(`Setting '${key}' has an unsupported value.`);
      }
      patch[key] = value;
      continue;
    }
    if (typeof value !== 'string') {
      throw new Error(`Setting '${key}' must be a string.`);
    }
    const isSecret = (SENSITIVE_FIELDS as string[]).includes(key);
    if (value.length > (isSecret ? MAX_SETTING_SECRET_LENGTH : MAX_SETTING_TEXT_LENGTH)) {
      throw new Error(`Setting '${key}' exceeds the maximum length.`);
    }
    if (hasControlCharacters(value)) {
      throw new Error(`Setting '${key}' contains invalid control characters.`);
    }
    if (URL_SETTING_KEYS.has(key) && value.trim() !== '') {
      let parsed: URL;
      try {
        parsed = new URL(value);
      } catch {
        throw new Error(`Setting '${key}' must be a valid URL.`);
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`Setting '${key}' must use http or https.`);
      }
      if (key === 'updateFeedUrl' && (parsed.username || parsed.password)) {
        throw new Error(`Setting '${key}' must not embed credentials.`);
      }
    }
    if (PROXY_URL_SETTING_KEYS.has(key) && value.trim() !== '') {
      let parsed: URL;
      try {
        parsed = new URL(value);
      } catch {
        throw new Error(`Setting '${key}' must be a valid URL.`);
      }
      if (!PROXY_PROTOCOLS.has(parsed.protocol)) {
        throw new Error(`Setting '${key}' must use http, https, socks5, or socks5h.`);
      }
      if (parsed.username || parsed.password) {
        throw new Error(`Setting '${key}' must not embed credentials; use proxyUsername and proxyPassword.`);
      }
    }
    if (WEBHOOK_URL_SETTING_KEYS.has(key) && value.trim() !== '') {
      let parsed: URL;
      try {
        parsed = new URL(value);
      } catch {
        throw new Error(`Setting '${key}' must be a valid URL.`);
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`Setting '${key}' must use http or https.`);
      }
      if (parsed.username || parsed.password) {
        throw new Error(`Setting '${key}' must not embed credentials.`);
      }
    }
    patch[key] = value;
  }

  return patch as Partial<AppSettings>;
}

class SettingsStore {
  private filePath: string;
  private cache: AppSettings | null = null;
  private sessionSecrets: Map<string, string> = new Map();

  constructor() {
    this.filePath = path.join(os.homedir(), 'Documents', 'SecOpsScans', 'settings.json');
  }

  private isEncryptionAvailable(): boolean {
    return Boolean(safeStorage && safeStorage.isEncryptionAvailable());
  }

  private encryptField(value: string): string | null {
    if (!value) return '';
    if (this.isEncryptionAvailable()) {
      try {
        return safeStorage.encryptString(value).toString('base64');
      } catch (e) {
        logger.error('Failed to encrypt field via safeStorage', e);
        return null;
      }
    }
    // Fail-closed: do not return plaintext for file storage when encryption is unavailable
    return null;
  }

  private decryptField(value: string): string {
    if (!value) return '';
    if (this.isEncryptionAvailable()) {
      try {
        if (value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
          return safeStorage.decryptString(Buffer.from(value, 'base64'));
        }
      } catch {
        return value;
      }
    }
    return value;
  }

  /**
   * Internal get: returns decrypted values for execution engine use.
   */
  get(): AppSettings {
    if (this.cache) return this.cache;

    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw);
        
        // Decrypt sensitive fields
        SENSITIVE_FIELDS.forEach(field => {
          if (parsed[field]) {
            parsed[field] = this.decryptField(parsed[field]);
          } else if (this.sessionSecrets.has(field)) {
            // Restore from session-only memory fallback
            parsed[field] = this.sessionSecrets.get(field);
          }
        });
        
        const result: AppSettings = { ...DEFAULTS, ...parsed };
        this.cache = result;
        return result;
      }
    } catch (err) {
      logger.error('Failed to read settings', err);
    }

    const fallback: AppSettings = { ...DEFAULTS };
    this.cache = fallback;
    return fallback;
  }

  /**
   * Public get: safe for renderer consumption. Masked secrets and boolean metadata only.
   */
  getPublic(): PublicAppSettings {
    const current = this.get();
    const pub: Record<string, unknown> = { ...current };

    pub.hasAiApiKey = Boolean(current.aiApiKey);
    pub.hasAcunetixApiKey = Boolean(current.acunetixApiKey);
    pub.hasAcunetixPassword = Boolean(current.acunetixPassword);
    pub.hasWpscanApiToken = Boolean(current.wpscanApiToken);
    pub.hasInteractshToken = Boolean(current.interactshToken);
    pub.hasProxyPassword = Boolean(current.proxyPassword);
    pub.hasWebhookSecret = Boolean(current.webhookSecret);
    pub.isStorageEncrypted = this.isEncryptionAvailable();

    // Mask sensitive fields
    pub.aiApiKey = current.aiApiKey ? MASKED_SENTINEL : '';
    pub.acunetixApiKey = current.acunetixApiKey ? MASKED_SENTINEL : '';
    pub.acunetixPassword = current.acunetixPassword ? MASKED_SENTINEL : '';
    pub.wpscanApiToken = current.wpscanApiToken ? MASKED_SENTINEL : '';
    pub.interactshToken = current.interactshToken ? MASKED_SENTINEL : '';
    pub.proxyPassword = current.proxyPassword ? MASKED_SENTINEL : '';
    pub.webhookSecret = current.webhookSecret ? MASKED_SENTINEL : '';

    return pub as unknown as PublicAppSettings;
  }

  save(settings: Partial<AppSettings>): PublicAppSettings {
    const current = this.get();
    const previousCache = this.cache ? { ...this.cache } : null;
    const merged: AppSettings = { ...current };

    // Update fields, preserving existing secrets when sentinel is sent back
    for (const [k, v] of Object.entries(settings)) {
      const key = k as keyof AppSettings;
      if (SENSITIVE_FIELDS.includes(key)) {
        if (v === MASKED_SENTINEL) {
          // Keep current secret
          continue;
        }
      }
      (merged as unknown as Record<string, unknown>)[key] = v;
    }

    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;

    try {
      const toSave: Record<string, unknown> = { ...merged } as unknown as Record<string, unknown>;
      const encryptionOk = this.isEncryptionAvailable();

      // Encrypt sensitive fields before saving
      SENSITIVE_FIELDS.forEach(field => {
        const secretVal = toSave[field] as string;
        if (secretVal) {
          if (encryptionOk) {
            const encrypted = this.encryptField(secretVal);
            if (encrypted) {
              toSave[field] = encrypted;
            } else {
              delete toSave[field];
              this.sessionSecrets.set(field, secretVal);
            }
          } else {
            // Fail-closed: do NOT write plaintext secret to disk
            logger.warn(`SafeStorage unavailable: '${field}' kept in session memory only (fail-closed)`);
            delete toSave[field];
            this.sessionSecrets.set(field, secretVal);
          }
        }
      });
      
      // Atomic write: write to temp file then rename
      fs.writeFileSync(tmpPath, JSON.stringify(toSave, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.filePath);
      this.cache = merged;
      logger.info('Settings saved atomically');
    } catch (err) {
      if (fs.existsSync(tmpPath)) {
        try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
      }
      this.cache = previousCache;
      logger.error('Failed to save settings (cache rolled back)', err);
      throw new Error(`Failed to save settings: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }

    return this.getPublic();
  }
}

export const settingsStore = new SettingsStore();
