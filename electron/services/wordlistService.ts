import fs from 'node:fs';
import path from 'node:path';
import { logger } from './logger';
import { settingsStore } from './settings';
import {
  BUILTIN_WORDLIST_NAME,
  ensureBuiltinWordlist,
  inspectWordlist,
  wordlistsDir
} from './wordlists';

export interface WordlistInfo {
  name: string;
  path: string;
  entries: number;
  bytes: number;
  modifiedAt: string;
  active: boolean;
  builtin: boolean;
  usable: boolean;
  problem?: string;
}

export interface WordlistListResult {
  directory: string;
  activePath: string | null;
  wordlists: WordlistInfo[];
}

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const MAX_LISTED_WORDLISTS = 200;

function normalizeForCompare(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isInsideDirectory(dir: string, candidate: string): boolean {
  const root = path.resolve(dir);
  const resolved = path.resolve(candidate);
  return normalizeForCompare(resolved).startsWith(normalizeForCompare(root) + path.sep);
}

export function validateWordlistName(raw: unknown): string {
  if (typeof raw !== 'string' || !NAME_PATTERN.test(raw.trim())) {
    throw new Error('Invalid wordlist name.');
  }
  return raw.trim();
}

export class WordlistService {
  directory(): string {
    return wordlistsDir();
  }

  ensureDirectory(): string {
    const dir = this.directory();
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private activePath(): string | null {
    const configured = (settingsStore.get().wordlistPath || '').trim();
    return configured ? path.resolve(process.cwd(), configured) : null;
  }

  private describe(name: string, activePath: string | null): WordlistInfo {
    const filePath = path.join(this.directory(), name);
    const inspection = inspectWordlist(filePath);
    let modifiedAt = '';
    try {
      modifiedAt = fs.statSync(filePath).mtime.toISOString();
    } catch {
      // Missing files are reported through `usable: false`.
    }
    return {
      name,
      path: filePath,
      entries: inspection.entries,
      bytes: inspection.bytes,
      modifiedAt,
      active: activePath !== null && normalizeForCompare(activePath) === normalizeForCompare(filePath),
      builtin: name === BUILTIN_WORDLIST_NAME,
      usable: inspection.usable,
      ...(inspection.problem ? { problem: inspection.problem } : {})
    };
  }

  list(): WordlistListResult {
    const dir = this.ensureDirectory();
    if (!fs.existsSync(path.join(dir, BUILTIN_WORDLIST_NAME))) {
      ensureBuiltinWordlist();
    }
    const configuredPath = this.activePath();
    const builtinPath = path.join(dir, BUILTIN_WORDLIST_NAME);
    // With no configured path, FFUF silently falls back to the bundled list; surface that as active.
    const effectiveActivePath = configuredPath
      ?? (fs.existsSync(builtinPath) ? builtinPath : null);
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir, { withFileTypes: true })
        .filter(entry => entry.isFile() && !entry.name.startsWith('.'))
        .map(entry => entry.name)
        .slice(0, MAX_LISTED_WORDLISTS);
    } catch (error: unknown) {
      logger.warn(`Unable to list wordlists: ${error instanceof Error ? error.message : String(error)}`);
    }

    const wordlists = names
      .map(name => this.describe(name, effectiveActivePath))
      .sort((a, b) => {
        if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

    return {
      directory: dir,
      activePath: effectiveActivePath,
      wordlists
    };
  }

  importFile(sourcePath: string): WordlistInfo {
    if (typeof sourcePath !== 'string' || !sourcePath.trim()) {
      throw new Error('A source wordlist path is required.');
    }
    const source = path.resolve(sourcePath.trim());
    const inspection = inspectWordlist(source);
    if (!inspection.usable) {
      throw new Error(`Wordlist rejected: ${inspection.problem || 'file is not a usable UTF-8 wordlist.'}`);
    }

    const dir = this.ensureDirectory();
    if (isInsideDirectory(dir, source)) {
      return this.describe(path.basename(source), this.activePath());
    }

    const rawName = path.basename(source)
      .replace(/[^A-Za-z0-9._-]/g, '_')
      .replace(/^[._-]+/, '')
      .slice(0, 100);
    const baseName = rawName || 'imported.txt';
    const extension = path.extname(baseName);
    const stem = extension ? baseName.slice(0, -extension.length) : baseName;
    const suffix = extension || '.txt';

    let targetName = extension ? baseName : `${baseName}.txt`;
    for (let attempt = 2; fs.existsSync(path.join(dir, targetName)) && attempt <= 100; attempt++) {
      targetName = `${stem}-${attempt}${suffix}`;
    }
    if (fs.existsSync(path.join(dir, targetName))) {
      throw new Error('Unable to choose a unique wordlist filename.');
    }

    const target = path.join(dir, targetName);
    fs.copyFileSync(source, target);
    const copied = inspectWordlist(target);
    if (!copied.usable) {
      fs.rmSync(target, { force: true });
      throw new Error(`Wordlist could not be copied safely: ${copied.problem || 'unknown validation failure.'}`);
    }

    logger.info(`Imported wordlist '${targetName}' (${copied.entries} entries, ${copied.bytes} bytes)`);
    return this.describe(targetName, this.activePath());
  }

  setActive(name: string | null): WordlistListResult {
    if (name === null || name === '') {
      const builtin = ensureBuiltinWordlist();
      if (!builtin) throw new Error('Bundled wordlist could not be created.');
      settingsStore.save({ wordlistPath: builtin });
      return this.list();
    }

    const safeName = validateWordlistName(name);
    const filePath = path.join(this.directory(), safeName);
    if (!fs.existsSync(filePath)) throw new Error('Wordlist does not exist.');
    const inspection = inspectWordlist(filePath);
    if (!inspection.usable) throw new Error(inspection.problem || 'Wordlist is not usable.');
    settingsStore.save({ wordlistPath: filePath });
    return this.list();
  }

  remove(name: string): WordlistListResult {
    const safeName = validateWordlistName(name);
    if (safeName === BUILTIN_WORDLIST_NAME) {
      throw new Error('The bundled wordlist cannot be deleted.');
    }
    const filePath = path.join(this.directory(), safeName);
    if (!isInsideDirectory(this.directory(), filePath) || !fs.existsSync(filePath)) {
      throw new Error('Wordlist does not exist.');
    }
    const activePath = this.activePath();
    if (activePath && normalizeForCompare(activePath) === normalizeForCompare(filePath)) {
      throw new Error('Cannot delete the active wordlist. Select another list first.');
    }
    fs.rmSync(filePath, { force: true });
    logger.info(`Deleted wordlist '${safeName}'`);
    return this.list();
  }
}

export const wordlistService = new WordlistService();
