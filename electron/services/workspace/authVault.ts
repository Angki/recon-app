import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { logger } from '../logger';
import { authService, type AuthProfile, type PersistedAuthProfile } from './authService';

const VAULT_VERSION = 1;
const MAX_VAULT_BYTES = 5 * 1024 * 1024;

type KeyProtection = 'safeStorage' | 'injected-key';

interface StoredRecord {
  profile: Omit<AuthProfile, 'secretRef'>;
  encryptedSecret: string;
}

interface VaultDocument {
  version: number;
  protection: KeyProtection;
  records: StoredRecord[];
}

interface VaultKey {
  key: Buffer;
  protection: KeyProtection;
}

export interface KeyProvider {
  loadOrCreateKey(keyPath: string): Promise<VaultKey>;
}

export class SafeStorageKeyProvider implements KeyProvider {
  async loadOrCreateKey(keyPath: string): Promise<VaultKey> {
    const { safeStorage } = await import('electron');
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) {
      throw new Error(
        'OS-backed secure storage is unavailable. Auth profiles cannot be persisted on this system.'
      );
    }

    if (fs.existsSync(keyPath)) {
      try {
        const key = Buffer.from(safeStorage.decryptString(fs.readFileSync(keyPath)), 'base64');
        if (key.length !== 32) throw new Error('Invalid key length');
        return { key, protection: 'safeStorage' };
      } catch (error: unknown) {
        throw new Error(
          'The auth vault key cannot be unlocked by this OS user. Restore the original key file or remove the vault to start over.',
          { cause: error }
        );
      }
    }

    const key = crypto.randomBytes(32);
    fs.mkdirSync(path.dirname(keyPath), { recursive: true });
    fs.writeFileSync(keyPath, safeStorage.encryptString(key.toString('base64')), { mode: 0o600 });
    return { key, protection: 'safeStorage' };
  }
}

export class AuthVaultRepository {
  private readonly baseDir: string;
  private readonly vaultPath: string;
  private readonly keyPath: string;
  private readonly injectedKey?: Buffer;
  private readonly keyProvider: KeyProvider;

  constructor(
    baseDir: string = path.join(os.homedir(), 'Documents', 'SecOpsScans', 'auth'),
    injectedKey?: Buffer,
    keyProvider: KeyProvider = new SafeStorageKeyProvider()
  ) {
    this.baseDir = baseDir;
    this.vaultPath = path.join(baseDir, 'profiles.vault.json');
    this.keyPath = path.join(baseDir, 'vault.key');
    this.injectedKey = injectedKey;
    this.keyProvider = keyProvider;
  }

  private async resolveKey(): Promise<VaultKey> {
    if (this.injectedKey) {
      if (this.injectedKey.length !== 32) {
        throw new Error('Injected auth vault key must be 32 bytes.');
      }
      return { key: this.injectedKey, protection: 'injected-key' };
    }
    return this.keyProvider.loadOrCreateKey(this.keyPath);
  }

  private encrypt(plaintext: string, key: Buffer): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
  }

  private decrypt(payload: string, key: Buffer): string {
    const raw = Buffer.from(payload, 'base64');
    if (raw.length < 29) throw new Error('Encrypted vault record is truncated.');
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }

  async load(): Promise<PersistedAuthProfile[]> {
    if (!fs.existsSync(this.vaultPath)) return [];

    const stats = fs.statSync(this.vaultPath);
    if (stats.size > MAX_VAULT_BYTES) {
      throw new Error('Auth vault file exceeds the expected size limit.');
    }

    let document: VaultDocument;
    try {
      document = JSON.parse(fs.readFileSync(this.vaultPath, 'utf8')) as VaultDocument;
    } catch (error: unknown) {
      throw new Error('Auth vault file is not valid JSON.', { cause: error });
    }

    if (!document || document.version !== VAULT_VERSION || !Array.isArray(document.records)) {
      throw new Error('Auth vault file uses an unsupported format.');
    }

    const { key } = await this.resolveKey();
    return document.records.map(record => {
      if (!record?.profile?.id || !record.profile.name || !record.profile.type || typeof record.encryptedSecret !== 'string') {
        throw new Error('Auth vault contains an invalid profile record.');
      }
      let rawSecret: string;
      try {
        rawSecret = this.decrypt(record.encryptedSecret, key);
      } catch (error: unknown) {
        throw new Error(
          `Stored credentials for profile '${record.profile.name}' could not be decrypted. ` +
          'The vault key may belong to a different OS user or machine.',
          { cause: error }
        );
      }
      return {
        profile: {
          ...record.profile,
          secretRef: `vault://auth/${record.profile.id}/token`,
          createdAt: record.profile.createdAt || new Date().toISOString(),
          updatedAt: record.profile.updatedAt || new Date().toISOString()
        },
        rawSecret
      };
    });
  }

  async save(records: PersistedAuthProfile[]): Promise<void> {
    fs.mkdirSync(this.baseDir, { recursive: true });
    const { key, protection } = await this.resolveKey();

    const document: VaultDocument = {
      version: VAULT_VERSION,
      protection,
      records: records.map(({ profile, rawSecret }) => {
        const { secretRef: _secretRef, ...storedProfile } = profile;
        return {
          profile: storedProfile,
          encryptedSecret: this.encrypt(rawSecret, key)
        };
      })
    };

    const temporary = `${this.vaultPath}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(document, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, this.vaultPath);
  }
}

export const authVault = new AuthVaultRepository();

let loadPromise: Promise<void> | null = null;

export function ensureAuthProfilesLoaded(): Promise<void> {
  if (!loadPromise) {
    loadPromise = (async () => {
      const records = await authVault.load();
      authService.hydrate(records);
      logger.info(`Loaded ${records.length} auth profile(s) from the encrypted vault`);
    })().catch((error: unknown) => {
      loadPromise = null;
      throw error;
    });
  }
  return loadPromise;
}

export async function persistAuthProfiles(): Promise<void> {
  await authVault.save(authService.exportProfiles());
}
