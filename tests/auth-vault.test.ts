import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { AuthVaultRepository } from '../electron/services/workspace/authVault';
import { AuthService } from '../electron/services/workspace/authService';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'recon-auth-vault-'));
}

test('persists auth profiles encrypted and hydrates them for launch', async () => {
  const dir = tempDir();
  const repo = new AuthVaultRepository(dir, crypto.randomBytes(32));
  const service = new AuthService();
  const profile = service.createProfile({
    name: 'Production bearer',
    type: 'bearer',
    rawSecret: 'super-secret-token-value',
    expiresAt: new Date(Date.now() + 3600_000).toISOString()
  });

  await repo.save(service.exportProfiles());

  const vaultPath = path.join(dir, 'profiles.vault.json');
  const rawVault = fs.readFileSync(vaultPath, 'utf8');
  assert.equal(rawVault.includes('super-secret-token-value'), false);
  assert.equal(rawVault.includes('vault://'), false);
  assert.equal(fs.existsSync(path.join(dir, 'vault.key')), false);

  const records = await repo.load();
  assert.equal(records.length, 1);
  assert.equal(records[0].rawSecret, 'super-secret-token-value');
  assert.match(records[0].profile.secretRef, /^vault:\/\/auth\//);

  const hydrated = new AuthService();
  hydrated.hydrate(records);
  const restored = hydrated.getProfile(profile.id);
  assert.ok(restored);
  const launch = await hydrated.validateSessionForLaunch(restored);
  assert.equal(launch.resolvedHeader, 'Bearer super-secret-token-value');
});

test('rejects decryption when the vault key does not match', async () => {
  const dir = tempDir();
  const service = new AuthService();
  service.createProfile({ name: 'Rotated key', type: 'apiKey', rawSecret: 'api-key-value', headerName: 'X-API-Key' });
  await new AuthVaultRepository(dir, crypto.randomBytes(32)).save(service.exportProfiles());

  const wrongKeyRepo = new AuthVaultRepository(dir, crypto.randomBytes(32));
  await assert.rejects(() => wrongKeyRepo.load(), /could not be decrypted/);
});

test('removing a profile clears its in-memory secret', () => {
  const service = new AuthService();
  const profile = service.createProfile({ name: 'Temporary', type: 'basic', rawSecret: 'user:pass' });
  assert.equal(service.getPublicProfile(profile).hasSecret, true);
  assert.equal(service.removeProfile(profile.id), true);
  assert.equal(service.getProfile(profile.id), undefined);
  assert.equal(service.getPublicProfile(profile).hasSecret, false);
  assert.equal(service.removeProfile(profile.id), false);
});
