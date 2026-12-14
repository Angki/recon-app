import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSettingsPatch } from '../electron/services/settings';
import { buildNetworkEnvironment, buildProxyUrl } from '../electron/services/platform/networkEnv';

test('proxy and CA settings validation', async t => {
  await t.test('accepts supported proxy schemes and CA paths', () => {
    const patch = validateSettingsPatch({
      proxyUrl: 'http://127.0.0.1:8080',
      proxyBypass: '127.0.0.1,localhost,.internal',
      customCaPath: 'C:\\certs\\corp-root.pem',
      proxyUsername: 'scanner',
      proxyPassword: 'not-printed'
    });
    assert.equal(patch.proxyUrl, 'http://127.0.0.1:8080');
    assert.equal(patch.customCaPath, 'C:\\certs\\corp-root.pem');

    assert.doesNotThrow(() => validateSettingsPatch({ proxyUrl: 'socks5://127.0.0.1:1080' }));
    assert.doesNotThrow(() => validateSettingsPatch({ proxyUrl: 'https://proxy.corp.example:8443' }));
    assert.doesNotThrow(() => validateSettingsPatch({ proxyUrl: '' }));
  });

  await t.test('rejects unsupported schemes and embedded proxy credentials', () => {
    assert.throws(() => validateSettingsPatch({ proxyUrl: 'ftp://proxy.example:21' }), /must use http, https, socks5, or socks5h/);
    assert.throws(() => validateSettingsPatch({ proxyUrl: 'http://user:pass@proxy.example:8080' }), /must not embed credentials/);
    assert.throws(() => validateSettingsPatch({ proxyUrl: 'not a url' }), /must be a valid URL/);
  });

  await t.test('rejects control characters in CA paths', () => {
    assert.throws(() => validateSettingsPatch({ customCaPath: 'C:\\certs\\bad\u0000.pem' }), /control characters/);
  });
});

test('proxy URL construction', async t => {
  await t.test('returns null for empty or invalid values', () => {
    assert.equal(buildProxyUrl({}), null);
    assert.equal(buildProxyUrl({ proxyUrl: '   ' }), null);
    assert.equal(buildProxyUrl({ proxyUrl: 'ftp://proxy.example' }), null);
    assert.equal(buildProxyUrl({ proxyUrl: 'http://user:pass@proxy.example' }), null);
    assert.equal(buildProxyUrl({ proxyUrl: 'still not a url' }), null);
  });

  await t.test('supports http, https, and socks5 proxies', () => {
    assert.equal(buildProxyUrl({ proxyUrl: 'http://127.0.0.1:8080' }), 'http://127.0.0.1:8080/');
    assert.equal(buildProxyUrl({ proxyUrl: 'https://proxy.example:8443' }), 'https://proxy.example:8443/');
    assert.match(buildProxyUrl({ proxyUrl: 'socks5://127.0.0.1:1080' }) || '', /^socks5:\/\/127\.0\.0\.1:1080\/?$/);
  });

  await t.test('adds separate credentials with percent encoding', () => {
    const proxy = buildProxyUrl({
      proxyUrl: 'http://proxy.example:8080',
      proxyUsername: 'scanner@corp',
      proxyPassword: 'p@ss word:1'
    });
    assert.ok(proxy);
    assert.match(proxy, /^http:\/\/scanner%40corp:/);
    assert.ok(proxy.endsWith('@proxy.example:8080/'));
  });
});

test('scanner network environment injection', async t => {
  await t.test('exports uppercase and lowercase proxy variables plus bypass', () => {
    const base = { PATH: 'C:\\bin', HTTP_PROXY: 'http://old.example:8080' };
    const env = buildNetworkEnvironment(
      {
        proxyUrl: 'http://127.0.0.1:8080',
        proxyBypass: '127.0.0.1,localhost'
      },
      base,
      () => false
    );

    assert.equal(env.HTTP_PROXY, 'http://127.0.0.1:8080/');
    assert.equal(env.HTTPS_PROXY, env.HTTP_PROXY);
    assert.equal(env.http_proxy, env.HTTP_PROXY);
    assert.equal(env.https_proxy, env.HTTP_PROXY);
    assert.equal(env.NO_PROXY, '127.0.0.1,localhost');
    assert.equal(env.no_proxy, '127.0.0.1,localhost');
    assert.equal(env.PATH, 'C:\\bin');
    assert.equal(base.HTTP_PROXY, 'http://old.example:8080', 'base environment is not mutated');
  });

  await t.test('omits bypass when it is blank', () => {
    const env = buildNetworkEnvironment({ proxyUrl: 'http://127.0.0.1:8080', proxyBypass: '   ' }, {}, () => false);
    assert.equal(env.NO_PROXY, undefined);
    assert.equal(env.no_proxy, undefined);
  });

  await t.test('exports CA bundle variables only for an existing file', () => {
    const caPath = 'C:\\certs\\corp-root.pem';
    const env = buildNetworkEnvironment({ customCaPath: caPath }, {}, file => file === caPath);

    assert.equal(env.SSL_CERT_FILE, caPath);
    assert.equal(env.REQUESTS_CA_BUNDLE, caPath);
    assert.equal(env.CURL_CA_BUNDLE, caPath);
    assert.equal(env.NODE_EXTRA_CA_CERTS, caPath);
    assert.equal(env.GIT_SSL_CAINFO, caPath);

    const missing = buildNetworkEnvironment({ customCaPath: caPath }, {}, () => false);
    assert.equal(missing.SSL_CERT_FILE, undefined);
    assert.equal(missing.NODE_EXTRA_CA_CERTS, undefined);
  });

  await t.test('leaves the environment untouched without network settings', () => {
    const base = { PATH: 'C:\\bin', HTTP_PROXY: 'http://corp.example:8080' };
    const env = buildNetworkEnvironment({ proxyUrl: '', customCaPath: '' }, base, () => true);
    assert.deepEqual(env, base);
  });

  await t.test('never leaks proxy credentials into other variables', () => {
    const env = buildNetworkEnvironment(
      {
        proxyUrl: 'http://proxy.example:8080',
        proxyUsername: 'scanner',
        proxyPassword: 'super-secret'
      },
      {},
      () => false
    );
    const nonProxyValues = Object.entries(env)
      .filter(([key]) => !/proxy/i.test(key))
      .map(([, value]) => String(value));
    assert.equal(nonProxyValues.some(value => value.includes('super-secret')), false);
  });
});
