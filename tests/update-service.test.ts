import test from 'node:test';
import assert from 'node:assert/strict';
import {
  UpdateService,
  compareVersions,
  displayFeedUrl,
  parseAuthenticodeOutput,
  parseLatestMetadata,
  resolveFeedUrl,
  type RuntimeInfo
} from '../electron/services/updateService';

const RUNTIME: RuntimeInfo = {
  version: '1.0.0',
  packaged: true,
  platform: 'win32',
  arch: 'x64',
  execPath: 'C:\\Program Files\\Recon App\\Recon App.exe'
};

const FEED_URL = 'https://updates.example.test/recon-app/latest.yml';

function latestYml(version: string, overrides: { path?: string | null; files?: string | null; releaseDate?: string } = {}): string {
  const installer = overrides.path === null ? '' : `path: ${overrides.path || `Recon App Setup ${version}.exe`}\n`;
  const files = overrides.files === null
    ? ''
    : overrides.files || [
        'files:',
        `  - url: Recon App Setup ${version}.exe`,
        '    sha512: c2hhNTEyLWRpZ2VzdA==',
        '    size: 1048576',
        `  - url: Recon App Setup ${version}.exe.blockmap`,
        '    size: 2048',
        ''
      ].join('\n');
  return [
    `version: ${version}`,
    files,
    installer,
    'sha512: cm9vdC1zaGE1MTI=',
    `releaseDate: '${overrides.releaseDate || '2026-10-24T10:00:00.000Z'}'`,
    ''
  ].join('\n');
}

function runtime(overrides: Partial<RuntimeInfo> = {}): RuntimeInfo {
  return { ...RUNTIME, ...overrides };
}

function scriptedFetch(handler: (url: string) => Response | Promise<Response>) {
  const calls: string[] = [];
  const impl = (async (input: string | URL | { url: string }) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    return await handler(url);
  }) as typeof fetch;
  return { impl, calls };
}

test('update readiness service', async t => {
  await t.test('orders semantic versions including prereleases', () => {
    assert.equal(compareVersions('1.0.0', '1.0.1'), -1);
    assert.equal(compareVersions('v1.10.0', '1.9.9'), 1);
    assert.equal(compareVersions('1.0.0+build.2', '1.0.0+build.1'), 0);
    assert.equal(compareVersions('2.0.0-beta.2', '2.0.0-beta.10'), -1);
    assert.equal(compareVersions('2.0.0-beta', '2.0.0'), -1);
    assert.equal(compareVersions('2.0.0', '2.0.0'), 0);
    assert.throws(() => compareVersions('latest', '1.0.0'), /invalid version/i);
  });

  await t.test('parses electron-builder latest.yml metadata', () => {
    const metadata = parseLatestMetadata(latestYml('1.2.3'));
    assert.equal(metadata.version, '1.2.3');
    assert.equal(metadata.path, 'Recon App Setup 1.2.3.exe');
    assert.equal(metadata.sha512, 'cm9vdC1zaGE1MTI=');
    assert.equal(metadata.releaseDate, '2026-10-24T10:00:00.000Z');
    assert.equal(metadata.files.length, 2);
    assert.deepEqual(metadata.files[0], {
      url: 'Recon App Setup 1.2.3.exe',
      sha512: 'c2hhNTEyLWRpZ2VzdA==',
      size: 1048576
    });
    assert.equal(metadata.files[1].size, 2048);

    assert.throws(() => parseLatestMetadata('<html>not a feed</html>'), /missing a version/i);
    assert.throws(() => parseLatestMetadata('version: latest\n'), /semantic version/i);
  });

  await t.test('normalizes feed URLs and strips secrets from display output', () => {
    assert.equal(resolveFeedUrl('https://updates.example.test/recon-app'), 'https://updates.example.test/recon-app/latest.yml');
    assert.equal(resolveFeedUrl('https://updates.example.test/recon-app/'), 'https://updates.example.test/recon-app/latest.yml');
    assert.equal(resolveFeedUrl('https://updates.example.test/custom.yaml'), 'https://updates.example.test/custom.yaml');
    assert.equal(
      resolveFeedUrl('https://updates.example.test/app?channel=beta'),
      'https://updates.example.test/app/latest.yml?channel=beta'
    );
    assert.equal(displayFeedUrl('https://updates.example.test/app?token=secret'), 'https://updates.example.test/app/latest.yml');
    assert.throws(() => resolveFeedUrl('ftp://updates.example.test/feed'), /http or https/i);
    assert.throws(() => resolveFeedUrl('https://user:pass@updates.example.test/feed'), /credentials/i);
    assert.throws(() => resolveFeedUrl('   '), /not configured/i);
  });

  await t.test('reports NOT_CONFIGURED without any network request', async () => {
    const { impl, calls } = scriptedFetch(() => { throw new Error('must not be called'); });
    const service = new UpdateService({ getRuntimeInfo: () => runtime(), fetchImpl: impl });
    const result = await service.checkForUpdates('');
    assert.equal(result.status, 'NOT_CONFIGURED');
    assert.equal(calls.length, 0);
  });

  await t.test('reports an available update and resolves the installer URL', async () => {
    const { impl, calls } = scriptedFetch(() => new Response(latestYml('1.2.0'), { status: 200 }));
    const service = new UpdateService({ getRuntimeInfo: () => runtime(), fetchImpl: impl });
    const result = await service.checkForUpdates(FEED_URL);

    assert.equal(result.status, 'UPDATE_AVAILABLE');
    assert.equal(result.currentVersion, '1.0.0');
    assert.equal(result.latestVersion, '1.2.0');
    assert.equal(result.downloadUrl, 'https://updates.example.test/recon-app/Recon%20App%20Setup%201.2.0.exe');
    assert.equal(result.sha512, 'c2hhNTEyLWRpZ2VzdA==');
    assert.equal(result.size, 1048576);
    assert.equal(result.releaseDate, '2026-10-24T10:00:00.000Z');
    assert.equal(calls.length, 1, 'the check must not fetch the installer');
  });

  await t.test('treats equal and older feed versions as up to date', async () => {
    for (const version of ['1.0.0', '0.9.9']) {
      const { impl } = scriptedFetch(() => new Response(latestYml(version), { status: 200 }));
      const service = new UpdateService({ getRuntimeInfo: () => runtime(), fetchImpl: impl });
      const result = await service.checkForUpdates(FEED_URL);
      assert.equal(result.status, 'UP_TO_DATE');
      assert.equal(result.latestVersion, version);
    }
  });

  await t.test('falls back when a feed publishes no installer path', async () => {
    const feed = `version: 1.2.0\nreleaseDate: '2026-10-24T10:00:00.000Z'\n`;
    const { impl } = scriptedFetch(() => new Response(feed, { status: 200 }));
    const service = new UpdateService({ getRuntimeInfo: () => runtime(), fetchImpl: impl });
    const result = await service.checkForUpdates(FEED_URL);
    assert.equal(result.status, 'UPDATE_AVAILABLE');
    assert.equal(result.downloadUrl, undefined);
  });

  await t.test('refuses unsafe installer URLs from the feed', async () => {
    const feed = latestYml('1.2.0', { path: 'javascript:alert(1)', files: null });
    const { impl } = scriptedFetch(() => new Response(feed, { status: 200 }));
    const service = new UpdateService({ getRuntimeInfo: () => runtime(), fetchImpl: impl });
    const result = await service.checkForUpdates(FEED_URL);
    assert.equal(result.status, 'UPDATE_AVAILABLE');
    assert.equal(result.downloadUrl, undefined);

    const credentialFeed = latestYml('1.2.0', { path: 'https://user:pass@evil.example.test/payload.exe', files: null });
    const second = scriptedFetch(() => new Response(credentialFeed, { status: 200 }));
    const secondService = new UpdateService({ getRuntimeInfo: () => runtime(), fetchImpl: second.impl });
    const secondResult = await secondService.checkForUpdates(FEED_URL);
    assert.equal(secondResult.downloadUrl, undefined);
  });

  await t.test('surfaces HTTP errors, malformed feeds, and oversized responses', async () => {
    const cases: Array<{ makeResponse: () => Response; pattern: RegExp }> = [
      { makeResponse: () => new Response('nope', { status: 503 }), pattern: /HTTP 503/ },
      { makeResponse: () => new Response('<html>login</html>', { status: 200 }), pattern: /missing a version/i },
      { makeResponse: () => new Response('x'.repeat(300 * 1024), { status: 200 }), pattern: /exceeds.*256 KiB/i },
      { makeResponse: () => new Response('version: 1.2.0\n', { status: 200, headers: { 'content-length': '999999' } }), pattern: /exceeds.*256 KiB/i }
    ];

    for (const item of cases) {
      const { impl } = scriptedFetch(() => item.makeResponse());
      const service = new UpdateService({ getRuntimeInfo: () => runtime(), fetchImpl: impl });
      const result = await service.checkForUpdates(FEED_URL);
      assert.equal(result.status, 'FEED_UNAVAILABLE');
      assert.match(result.error || '', item.pattern);
    }
  });

  await t.test('follows safe redirects and resolves relative artifacts against the final URL', async () => {
    const { impl, calls } = scriptedFetch(url => {
      if (url === 'https://updates.example.test/recon-app/latest.yml') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://cdn.example.test/releases/latest.yml' }
        });
      }
      if (url === 'https://cdn.example.test/releases/latest.yml') {
        return new Response(latestYml('1.2.0'), { status: 200 });
      }
      return new Response('missing', { status: 404 });
    });
    const service = new UpdateService({ getRuntimeInfo: () => runtime(), fetchImpl: impl });
    const result = await service.checkForUpdates(FEED_URL);

    assert.equal(result.status, 'UPDATE_AVAILABLE');
    assert.equal(result.downloadUrl, 'https://cdn.example.test/releases/Recon%20App%20Setup%201.2.0.exe');
    assert.equal(calls.length, 2);
  });

  await t.test('blocks redirects to non-http protocols', async () => {
    const { impl } = scriptedFetch(() => new Response(null, {
      status: 302,
      headers: { location: 'file:///C:/Windows/System32/calc.exe' }
    }));
    const service = new UpdateService({ getRuntimeInfo: () => runtime(), fetchImpl: impl });
    const result = await service.checkForUpdates(FEED_URL);
    assert.equal(result.status, 'FEED_UNAVAILABLE');
    assert.match(result.error || '', /unsupported URL/i);
  });

  await t.test('does not call the network for invalid feed URLs and hides credentials', async () => {
    const { impl, calls } = scriptedFetch(() => { throw new Error('must not be called'); });
    const service = new UpdateService({ getRuntimeInfo: () => runtime(), fetchImpl: impl });
    const result = await service.checkForUpdates('https://user:secret@updates.example.test/feed');
    assert.equal(result.status, 'FEED_UNAVAILABLE');
    assert.match(result.error || '', /credentials/i);
    assert.equal(calls.length, 0);
    assert.equal(JSON.stringify(result).includes('secret'), false);
  });

  await t.test('maps Authenticode output to honest signature states', () => {
    assert.deepEqual(parseAuthenticodeOutput('{"Status":"Valid","Subject":"CN=Acme Security"}'), {
      status: 'SIGNED',
      detail: 'Authenticode signature is valid.',
      signer: 'CN=Acme Security'
    });
    assert.equal(parseAuthenticodeOutput('{"Status":"NotSigned","Subject":null}').status, 'UNSIGNED');
    assert.equal(parseAuthenticodeOutput('{"Status":"HashMismatch"}').status, 'UNKNOWN');
    assert.equal(parseAuthenticodeOutput('not json').status, 'UNKNOWN');
  });

  await t.test('reports development builds without invoking signature checks', async () => {
    let checks = 0;
    const service = new UpdateService({
      getRuntimeInfo: () => runtime({ packaged: false, version: '2.5.0' }),
      signatureChecker: async () => { checks += 1; return { status: 'SIGNED', detail: 'unexpected' }; }
    });
    const info = await service.getBuildInfo('https://updates.example.test/app?token=hidden');
    assert.equal(info.version, '2.5.0');
    assert.equal(info.packaged, false);
    assert.equal(info.signature.status, 'NOT_APPLICABLE');
    assert.equal(info.updateFeed.configured, true);
    assert.equal(info.updateFeed.displayUrl, 'https://updates.example.test/app/latest.yml');
    assert.equal(info.updatePolicy.automaticDownload, false);
    assert.equal(info.updatePolicy.automaticInstall, false);
    assert.equal(checks, 0);
  });

  await t.test('checks and caches the packaged executable signature', async () => {
    let checks = 0;
    const service = new UpdateService({
      getRuntimeInfo: () => runtime(),
      signatureChecker: async execPath => {
        checks += 1;
        assert.equal(execPath, RUNTIME.execPath);
        return { status: 'SIGNED', detail: 'Authenticode signature is valid.', signer: 'CN=Acme Security' };
      }
    });
    const first = await service.getBuildInfo('');
    const second = await service.getBuildInfo('');
    assert.equal(first.signature.status, 'SIGNED');
    assert.equal(first.updateFeed.configured, false);
    assert.equal(second.signature.status, 'SIGNED');
    assert.equal(checks, 1, 'signature lookups must be cached briefly');
  });
});
