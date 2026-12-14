import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXIT_INCOMPLETE,
  EXIT_INTERNAL,
  EXIT_INTERRUPTED,
  EXIT_TIMEOUT,
  EXIT_USAGE,
  displayTarget,
  exitCodeForScanResult,
  isTerminalScanStatus,
  parseHeadlessArgs,
  parseScopeJson
} from '../electron/cli/args';
import {
  createHeadlessSender,
  runHeadlessCli,
  waitForScanTerminal,
  type HeadlessScanEvent
} from '../electron/cli/headless';

const CWD = 'C:\\work\\recon';

function runArgs(...args: string[]) {
  return parseHeadlessArgs(['electron.exe', '.', '--headless', ...args], CWD);
}

test('headless argument parsing', async t => {
  await t.test('help wins over other arguments', () => {
    const parsed = parseHeadlessArgs(['electron.exe', '.', '--headless', '--help', '--bogus'], CWD);
    assert.equal(parsed.kind, 'help');
  });

  await t.test('version wins over scan arguments', () => {
    const parsed = parseHeadlessArgs(['electron.exe', '.', '--headless', '--version', '--target', 'example.com'], CWD);
    assert.equal(parsed.kind, 'version');
  });

  await t.test('normalizes a target without scheme and defaults', () => {
    const parsed = runArgs('--target', 'example.com');
    assert.equal(parsed.kind, 'run');
    if (parsed.kind !== 'run') return;
    assert.equal(parsed.options.target, 'https://example.com/');
    assert.equal(parsed.options.tools, undefined);
    assert.equal(parsed.options.format, 'html');
    assert.equal(parsed.options.timeoutSeconds, 3600);
    assert.equal(parsed.options.quiet, false);
    assert.equal(parsed.options.json, false);
  });

  await t.test('keeps query string but strips fragment', () => {
    const parsed = runArgs('--target', 'https://example.com/path?token=abc#section');
    assert.equal(parsed.kind, 'run');
    if (parsed.kind !== 'run') return;
    assert.equal(parsed.options.target, 'https://example.com/path?token=abc');
  });

  await t.test('rejects embedded credentials and non-http schemes', () => {
    const credentials = runArgs('--target', 'https://user:pass@example.com');
    assert.equal(credentials.kind, 'error');
    const ftp = runArgs('--target', 'ftp://example.com');
    assert.equal(ftp.kind, 'error');
  });

  await t.test('requires a target', () => {
    const parsed = runArgs();
    assert.equal(parsed.kind, 'error');
  });

  await t.test('deduplicates and validates engine names', () => {
    const parsed = runArgs('--target', 'example.com', '--tools', 'nuclei, nuclei, wapiti');
    assert.equal(parsed.kind, 'run');
    if (parsed.kind !== 'run') return;
    assert.deepEqual(parsed.options.tools, ['nuclei', 'wapiti']);

    const invalid = runArgs('--target', 'example.com', '--tools', 'nuclei,../evil');
    assert.equal(invalid.kind, 'error');
  });

  await t.test('validates timeout bounds', () => {
    assert.equal(runArgs('--target', 'example.com', '--timeout', '10').kind, 'error');
    assert.equal(runArgs('--target', 'example.com', '--timeout', 'abc').kind, 'error');
    const accepted = runArgs('--target', 'example.com', '--timeout', '120');
    assert.equal(accepted.kind, 'run');
    if (accepted.kind !== 'run') return;
    assert.equal(accepted.options.timeoutSeconds, 120);
  });

  await t.test('infers report format from output and supports aliases', () => {
    const sarif = runArgs('--target', 'example.com', '--output', 'out/findings.SARIF.json');
    assert.equal(sarif.kind, 'run');
    if (sarif.kind !== 'run') return;
    assert.equal(sarif.options.format, 'sarif');
    assert.equal(sarif.options.output, 'C:\\work\\recon\\out\\findings.SARIF.json');

    const markdown = runArgs('--target', 'example.com', '--format', 'markdown');
    assert.equal(markdown.kind, 'run');
    if (markdown.kind !== 'run') return;
    assert.equal(markdown.options.format, 'md');

    const unknown = runArgs('--target', 'example.com', '--output', 'out/report.txt');
    assert.equal(unknown.kind, 'error');
  });

  await t.test('validates inline scope and fills defaults', () => {
    const parsed = runArgs('--target', 'https://example.com', '--scope', JSON.stringify({
      allowlistDomains: ['example.com', '*.example.com']
    }));
    assert.equal(parsed.kind, 'run');
    if (parsed.kind !== 'run') return;
    assert.deepEqual(parsed.options.scope?.allowlistDomains, ['example.com', '*.example.com']);
    assert.deepEqual(parsed.options.scope?.excludedPaths, []);
    assert.deepEqual(parsed.options.scope?.excludedQueryParams, []);
    assert.equal(parsed.options.scope?.targetCanonical, 'https://example.com/');
  });

  await t.test('rejects malformed scope and conflicting scope sources', () => {
    assert.equal(runArgs('--target', 'example.com', '--scope', '{').kind, 'error');
    assert.equal(runArgs('--target', 'example.com', '--scope', '{}').kind, 'error');
    assert.equal(
      runArgs('--target', 'example.com', '--scope', '{"allowlistDomains":["example.com"]}', '--scope-file', 'scope.json').kind,
      'error'
    );
  });

  await t.test('accepts explicit config paths', () => {
    const parsed = runArgs('--target', 'example.com', '--config', 'configs/scan.json');
    assert.equal(parsed.kind, 'run');
    if (parsed.kind !== 'run') return;
    assert.equal(parsed.options.configPath, 'C:\\work\\recon\\configs\\scan.json');
  });

  await t.test('rejects unknown options', () => {
    const parsed = runArgs('--target', 'example.com', '--bogus');
    assert.equal(parsed.kind, 'error');
  });
});

test('scope validation details', async t => {
  await t.test('normalizes domains, prefixes, exclusions, and budget', () => {
    const result = parseScopeJson(JSON.stringify({
      id: 'eng-1',
      name: 'Engagement',
      allowlistDomains: ['example.com'],
      allowlistPrefixes: ['https://example.com/app'],
      excludedPaths: ['/logout'],
      excludedQueryParams: ['destroy'],
      budget: { maxTotalRequests: 500, rateLimitPerSecond: 5 }
    }), 'https://example.com/');
    assert.ok('scope' in result);
    if (!('scope' in result)) return;
    assert.equal(result.scope.id, 'eng-1');
    assert.deepEqual(result.scope.excludedPaths, ['/logout']);
    assert.equal(result.scope.budget?.maxTotalRequests, 500);
  });

  await t.test('rejects paths without a leading slash and invalid budgets', () => {
    const badPath = parseScopeJson(JSON.stringify({ allowlistDomains: ['example.com'], excludedPaths: ['logout'] }), 'https://example.com/');
    assert.ok('error' in badPath);
    const badBudget = parseScopeJson(JSON.stringify({ allowlistDomains: ['example.com'], budget: { maxTotalRequests: -1 } }), 'https://example.com/');
    assert.ok('error' in badBudget);
  });
});

test('exit code mapping', async t => {
  await t.test('terminal states', () => {
    assert.equal(isTerminalScanStatus('COMPLETED'), true);
    assert.equal(isTerminalScanStatus('DEGRADED'), false);
    assert.equal(exitCodeForScanResult({ status: 'COMPLETED', timedOut: false, interrupted: false, reportFailed: false }), 0);
    assert.equal(exitCodeForScanResult({ status: 'PARTIAL', timedOut: false, interrupted: false, reportFailed: false }), EXIT_INCOMPLETE);
    assert.equal(exitCodeForScanResult({ status: 'FAILED', timedOut: false, interrupted: false, reportFailed: false }), EXIT_INCOMPLETE);
    assert.equal(exitCodeForScanResult({ status: 'STOPPED', timedOut: true, interrupted: false, reportFailed: false }), EXIT_TIMEOUT);
    assert.equal(exitCodeForScanResult({ status: 'STOPPED', timedOut: false, interrupted: true, reportFailed: false }), EXIT_INTERRUPTED);
  });

  await t.test('report failure overrides a successful scan', () => {
    assert.equal(exitCodeForScanResult({ status: 'COMPLETED', timedOut: false, interrupted: false, reportFailed: true }), EXIT_INTERNAL);
  });

  await t.test('completed scan wins over a late timeout signal', () => {
    assert.equal(exitCodeForScanResult({ status: 'COMPLETED', timedOut: true, interrupted: false, reportFailed: false }), 0);
  });
});

test('target display strips query and credentials', () => {
  assert.equal(displayTarget('https://example.com/path?token=secret#x'), 'https://example.com/path');
  assert.equal(displayTarget('https://user:pass@example.com/path?token=secret'), 'https://example.com/path');
  assert.equal(displayTarget('not a url?secret=1'), 'not a url');
});

test('headless sender extracts only expected channels', () => {
  const events: HeadlessScanEvent[] = [];
  const sender = createHeadlessSender(event => events.push(event));

  sender.send('scan:status', { scanId: 'scan-1', scanner: 'nuclei', status: 'DEGRADED', reason: 'partial parse' });
  sender.send('scan:output', { scanId: 'scan-1', scanner: 'system', message: 'hello', type: 'stdout' });
  sender.send('scan:stats', { scanId: 'scan-1', stats: { nuclei: { high: 2 } } });
  sender.send('scan:status', null);
  sender.send('unknown:channel', { message: 'ignored' });

  assert.equal(sender.isDestroyed(), false);
  assert.equal(events.length, 3);
  assert.deepEqual(events[0], {
    kind: 'status',
    scanId: 'scan-1',
    scanner: 'nuclei',
    status: 'DEGRADED',
    reason: 'partial parse'
  });
  assert.equal(events[1].kind, 'output');
  assert.equal(events[2].kind, 'stats');
});

test('terminal waiting behavior', async t => {
  await t.test('returns immediately for an already terminal scan', async () => {
    let subscribed = false;
    const result = await waitForScanTerminal({
      scanId: 'scan-1',
      timeoutMs: 5000,
      subscribe: () => {
        subscribed = true;
        return () => {};
      },
      readStatus: () => 'COMPLETED',
      requestStop: async () => {}
    });
    assert.equal(subscribed, true);
    assert.deepEqual(result, { status: 'COMPLETED', timedOut: false, interrupted: false });
  });

  await t.test('resolves when the finished event arrives', async () => {
    let listener: ((event: { scanId: string; status: string }) => void) | null = null;
    const promise = waitForScanTerminal({
      scanId: 'scan-1',
      timeoutMs: 5000,
      subscribe: handler => {
        listener = handler;
        return () => {
          listener = null;
        };
      },
      readStatus: () => 'RUNNING',
      requestStop: async () => {}
    });
    setTimeout(() => listener?.({ scanId: 'scan-1', status: 'PARTIAL' }), 10);
    const result = await promise;
    assert.deepEqual(result, { status: 'PARTIAL', timedOut: false, interrupted: false });
    assert.equal(listener, null);
  });

  await t.test('stops the scan and reports a timeout', async () => {
    let status = 'RUNNING';
    let reason = '';
    const result = await waitForScanTerminal({
      scanId: 'scan-1',
      timeoutMs: 20,
      pollIntervalMs: 10,
      stopGraceMs: 500,
      subscribe: () => () => {},
      readStatus: () => status,
      requestStop: async stopReason => {
        reason = stopReason;
        status = 'STOPPED';
      }
    });
    assert.equal(result.timedOut, true);
    assert.equal(result.interrupted, false);
    assert.equal(result.status, 'STOPPED');
    assert.match(reason, /timeout/i);
  });

  await t.test('reports an operator interrupt', async () => {
    let status = 'RUNNING';
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);
    const result = await waitForScanTerminal({
      scanId: 'scan-1',
      timeoutMs: 5000,
      pollIntervalMs: 10,
      stopGraceMs: 500,
      signal: controller.signal,
      subscribe: () => () => {},
      readStatus: () => status,
      requestStop: async () => {
        status = 'STOPPED';
      }
    });
    assert.equal(result.interrupted, true);
    assert.equal(result.timedOut, false);
    assert.equal(result.status, 'STOPPED');
  });

  await t.test('returns the last status when graceful stop never finalizes', async () => {
    const result = await waitForScanTerminal({
      scanId: 'scan-1',
      timeoutMs: 10,
      pollIntervalMs: 10,
      stopGraceMs: 30,
      subscribe: () => () => {},
      readStatus: () => 'RUNNING',
      requestStop: async () => {}
    });
    assert.equal(result.timedOut, true);
    assert.equal(result.status, 'RUNNING');
  });
});

test('runHeadlessCli handles informational and invalid invocations without services', async t => {
  const collect = () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    return {
      stdout,
      stderr,
      context: {
        version: '9.9.9',
        cwd: CWD,
        stdout: (line: string) => stdout.push(line),
        stderr: (line: string) => stderr.push(line)
      }
    };
  };

  await t.test('help exits zero', async () => {
    const { stdout, stderr, context } = collect();
    const code = await runHeadlessCli(['electron.exe', '.', '--headless', '--help'], context);
    assert.equal(code, 0);
    assert.match(stdout.join('\n'), /headless scan CLI/);
    assert.equal(stderr.length, 0);
  });

  await t.test('version prints the app version', async () => {
    const { stdout, context } = collect();
    const code = await runHeadlessCli(['electron.exe', '.', '--headless', '--version'], context);
    assert.equal(code, 0);
    assert.match(stdout.join('\n'), /9\.9\.9/);
  });

  await t.test('usage errors exit with code 2', async () => {
    const { stdout, stderr, context } = collect();
    const code = await runHeadlessCli(['electron.exe', '.', '--headless', '--target', 'ftp://example.com'], context);
    assert.equal(code, EXIT_USAGE);
    assert.equal(stdout.length, 0);
    assert.match(stderr.join('\n'), /Only http/);
  });
});
