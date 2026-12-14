import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WordlistService } from '../electron/services/wordlistService';
import { settingsStore } from '../electron/services/settings';
import { resolveWordlist, BUILTIN_WORDLIST_NAME } from '../electron/services/wordlists';

function tempDir(t: { after: (fn: () => void) => void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recon-wordlists-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const WORDS = ['admin', 'login', 'api', 'docs', 'health', 'backup', 'config', '.env', 'uploads', 'graphql'];

test('wordlist manager', async t => {
  const original = settingsStore.get();
  settingsStore.save({ wordlistPath: '' });
  t.after(() => settingsStore.save({ wordlistPath: original.wordlistPath }));

  const service = new WordlistService();
  const sources = tempDir(t);

  await t.test('creates and marks the bundled list as the default', () => {
    const result = service.list();
    const builtin = result.wordlists.find(list => list.builtin);
    assert.ok(builtin, 'bundled wordlist must be listed');
    assert.equal(builtin.name, BUILTIN_WORDLIST_NAME);
    assert.equal(builtin.usable, true);
    assert.ok(builtin.entries >= 100);
    assert.equal(builtin.active, true, 'bundled list is effective when no path is configured');
    assert.equal(result.activePath, builtin.path);
  });

  await t.test('imports valid UTF-8 lists and de-duplicates filenames', () => {
    const source = path.join(sources, 'My Discovery List.txt');
    fs.writeFileSync(source, `# comment\n${WORDS.join('\n')}\n`, 'utf8');

    const first = service.importFile(source);
    assert.equal(first.name, 'My_Discovery_List.txt');
    assert.equal(first.entries, WORDS.length);
    assert.equal(first.usable, true);
    assert.ok(fs.existsSync(first.path));

    const second = service.importFile(source);
    assert.equal(second.name, 'My_Discovery_List-2.txt');
    assert.notEqual(second.path, first.path);
    assert.equal(second.entries, WORDS.length);
  });

  await t.test('rejects empty, tiny, UTF-16, and binary files', () => {
    const empty = path.join(sources, 'empty.txt');
    fs.writeFileSync(empty, '');
    assert.throws(() => service.importFile(empty), /empty/i);

    const tiny = path.join(sources, 'tiny.txt');
    fs.writeFileSync(tiny, 'admin\nlogin\n');
    assert.throws(() => service.importFile(tiny), /at least 8/i);

    const utf16 = path.join(sources, 'utf16.txt');
    fs.writeFileSync(utf16, Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(WORDS.join('\r\n'), 'utf16le')]));
    assert.throws(() => service.importFile(utf16), /UTF-16/i);

    const binary = path.join(sources, 'binary.txt');
    fs.writeFileSync(binary, Buffer.concat([Buffer.from(WORDS.join('\n')), Buffer.from([0x00, 0x01])]));
    assert.throws(() => service.importFile(binary), /Binary content/i);

    assert.throws(() => service.importFile(path.join(sources, 'missing.txt')), /does not exist/i);
  });

  await t.test('activates a managed list and makes FFUF resolution use it', () => {
    const activated = service.setActive('My_Discovery_List.txt');
    const active = activated.wordlists.find(list => list.active);
    assert.ok(active);
    assert.equal(active.name, 'My_Discovery_List.txt');
    assert.equal(settingsStore.get().wordlistPath, active.path);
    assert.equal(resolveWordlist(settingsStore.get().wordlistPath), active.path);
  });

  await t.test('protects the active and bundled lists from deletion', () => {
    assert.throws(() => service.remove('My_Discovery_List.txt'), /active wordlist/i);
    assert.throws(() => service.remove(BUILTIN_WORDLIST_NAME), /bundled wordlist/i);

    const reset = service.setActive(null);
    assert.equal(reset.wordlists.find(list => list.builtin)?.active, true);

    const afterDelete = service.remove('My_Discovery_List.txt');
    assert.equal(afterDelete.wordlists.some(list => list.name === 'My_Discovery_List.txt'), false);
    assert.equal(fs.existsSync(path.join(service.directory(), 'My_Discovery_List.txt')), false);
  });

  await t.test('rejects path traversal and malformed names', () => {
    assert.throws(() => service.remove('../escape.txt'), /Invalid wordlist name/i);
    assert.throws(() => service.remove('nested/path.txt'), /Invalid wordlist name/i);
    assert.throws(() => service.setActive('.hidden.txt'), /Invalid wordlist name/i);
    assert.throws(() => service.setActive('does-not-exist.txt'), /does not exist/i);
  });
});
