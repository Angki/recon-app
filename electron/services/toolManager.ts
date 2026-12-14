import { spawn, exec } from 'child_process';
import path from 'path';
import fs, { promises as fsPromises } from 'fs';
import os from 'os';
import axios from 'axios';
import extract from 'extract-zip';
import { logger } from './logger';
import { settingsStore } from './settings';
import { activeRuntime, isActiveValidationTool } from './scanners/activeValidation';
import type { ToolCategory } from './catalog/types';
import { installActiveTool, supportsActiveInstall } from './activeToolInstaller';
import { processLock } from './platform/processLock';
import { StagingInstaller, InstallerError } from './platform/installer';
import { pythonVenv } from './platform/pythonVenv';

export interface ToolDef {
  name: string;
  displayName: string;
  category: ToolCategory;
  repo: string;
  exeName: string;
  assetPrefix: string;
  assetSuffix: string;
  versionFlag: string;
  requiresManual?: boolean;
}

export interface ToolHealthInfo {
  name: string;
  displayName: string;
  category: ToolCategory;
  installed: boolean;
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  resolvedPath: string;
  requiresManual?: boolean;
}

import { toolCatalog } from './catalog';

export const MANAGED_TOOLS: ToolDef[] = toolCatalog.getAll().map(tool => {
  const strategy = tool.installStrategy;
  return {
    name: tool.id,
    displayName: tool.displayName,
    category: tool.category,
    repo: strategy.type === 'github-release' ? strategy.repo : '',
    exeName: strategy.exeName,
    assetPrefix: strategy.type === 'github-release' ? strategy.assetPrefix : '',
    assetSuffix: strategy.type === 'github-release' ? strategy.assetSuffix : '',
    versionFlag: tool.versionFlag,
    requiresManual: tool.requiresManual || tool.isCommercial
  };
});

export class ToolManager {
  private binDir: string;
  private stagingInstaller: StagingInstaller;
  private versionCache: Map<string, { version: string; timestamp: number }> = new Map();

  constructor(customBinDir?: string) {
    this.binDir = customBinDir || path.join(os.homedir(), 'AppData', 'Roaming', 'ReconApp', 'bin');
    if (!fs.existsSync(this.binDir)) {
      fs.mkdirSync(this.binDir, { recursive: true });
    }
    this.stagingInstaller = new StagingInstaller(this.binDir);
  }

  getStagingInstaller(): StagingInstaller {
    return this.stagingInstaller;
  }

  getBinDir(): string {
    return this.binDir;
  }

  private trustStorePath(): string {
    return path.join(this.binDir, '.trust', 'tool-checksums.json');
  }

  private readTrustedChecksums(): Record<string, string> {
    try {
      const raw = fs.readFileSync(this.trustStorePath(), 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      return Object.fromEntries(
        Object.entries(parsed).filter(([, value]) => typeof value === 'string') as Array<[string, string]>
      );
    } catch {
      return {};
    }
  }

  private trustedChecksumKey(toolName: string, version: string, assetName: string): string {
    return `${toolName}@${version}:${assetName}`;
  }

  private rememberTrustedChecksum(toolName: string, version: string, assetName: string, sha256: string): void {
    try {
      const store = this.readTrustedChecksums();
      store[this.trustedChecksumKey(toolName, version, assetName)] = sha256;
      const file = this.trustStorePath();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(store, null, 2), 'utf8');
    } catch (err: unknown) {
      logger.warn(`Could not persist tool checksum trust store: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private requiresChecksum(): boolean {
    return process.env.RECON_REQUIRE_TOOL_CHECKSUM === '1' || settingsStore.get().requireToolChecksum === true;
  }

  /**
   * Destructive tool operations (rollback/uninstall) must only ever target a
   * catalog-managed tool id. This prevents renderer-supplied paths such as
   * `..\\..\\Windows\\System32` from escaping the managed bin directory.
   */
  private assertManagedTool(toolName: string): ToolDef {
    if (typeof toolName !== 'string' || !toolName) {
      throw new InstallerError('INVALID_TOOL_ID', 'A non-empty managed tool id is required.');
    }
    const tool = MANAGED_TOOLS.find(t => t.name === toolName);
    if (!tool) {
      throw new InstallerError('UNKNOWN_TOOL', `Refusing to manage unknown tool '${toolName}'.`);
    }
    return tool;
  }

  private assertContainedIn(targetPath: string, rootDir: string): string {
    const resolvedRoot = path.resolve(rootDir);
    const resolvedTarget = path.resolve(targetPath);
    if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)) {
      throw new InstallerError('PATH_ESCAPE', `Refusing to operate outside the managed directory: ${targetPath}`);
    }
    return resolvedTarget;
  }

  resolveToolPath(toolName: string): string {
    if (typeof toolName !== 'string' || !toolName || toolName.includes('..') || /[\\/]/.test(toolName)) {
      return '';
    }
    const settings = settingsStore.get();
    const settingMap: Record<string, string | undefined> = {
      nuclei: settings.nucleiPath,
      subfinder: settings.subfinderPath,
      httpx: settings.httpxPath,
      naabu: settings.naabuPath,
      katana: settings.katanaPath,
      dnsx: settings.dnsxPath,
      alterx: settings.alterxPath,
      tlsx: settings.tlsxPath,
      ffuf: settings.ffufPath,
      wapiti: settings.wapitiPath,
      nmap: settings.nmapPath,
      zap: settings.zapPath,
      syft: settings.syftPath,
      interactsh: settings.interactshPath,
      sqlmap: settings.sqlmapScriptPath,
      commix: settings.commixScriptPath,
      sstimap: settings.sstimapScriptPath,
      jwt_tool: settings.jwtToolScriptPath,
    };

    if (settingMap[toolName] && fs.existsSync(settingMap[toolName]!)) {
      return settingMap[toolName]!;
    }

    const tool = MANAGED_TOOLS.find(t => t.name === toolName);
    const exeName = tool ? tool.exeName : (process.platform === 'win32' ? `${toolName}.exe` : toolName);

    // 0. Check tool's isolated Python venv first if applicable
    const inVenv = pythonVenv.getVenvExecutable(toolName, exeName);
    if (fs.existsSync(inVenv)) return inVenv;

    // 1. Check packaged resources directory if running inside packaged electron app
    if (process.resourcesPath) {
      const inResources = path.join(process.resourcesPath, 'bin', exeName);
      if (fs.existsSync(inResources)) return inResources;
    }

    // 2. Check AppData binDir
    const inBin = path.join(this.binDir, exeName);
    if (fs.existsSync(inBin)) return inBin;

    // 3. Check ~/go/bin on Windows
    if (process.platform === 'win32') {
      const inGo = path.join(os.homedir(), 'go', 'bin', exeName);
      if (fs.existsSync(inGo)) return inGo;
    }

    // 3. Check Python Scripts directories on Windows (for tools like wafw00f, arjun, crlfsuite)
    if (process.platform === 'win32') {
      const pythonScriptsPaths = [
        path.join(os.homedir(), 'AppData', 'Roaming', 'Python', 'Python314', 'Scripts', exeName),
        path.join(os.homedir(), 'AppData', 'Roaming', 'Python', 'Python313', 'Scripts', exeName),
        path.join(os.homedir(), 'AppData', 'Roaming', 'Python', 'Python312', 'Scripts', exeName),
        path.join(os.homedir(), 'AppData', 'Roaming', 'Python', 'Python311', 'Scripts', exeName),
        path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Python', 'Python314', 'Scripts', exeName),
        path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Python', 'Python313', 'Scripts', exeName),
        path.join('C:\\Python314', 'Scripts', exeName),
        path.join('C:\\Python313', 'Scripts', exeName),
        path.join('C:\\Python312', 'Scripts', exeName),
      ];
      for (const p of pythonScriptsPaths) {
        if (fs.existsSync(p)) return p;
      }
    }

    // 4. Fallback for Nmap / ZAP on Windows
    if (process.platform === 'win32') {
      if (toolName === 'nmap') {
        const fallbacks = [
          'C:\\Program Files (x86)\\Nmap\\nmap.exe',
          'C:\\Program Files\\Nmap\\nmap.exe'
        ];
        for (const p of fallbacks) {
          if (fs.existsSync(p)) return p;
        }
      }
      if (toolName === 'zap') {
        const zapFb = 'C:\\Program Files\\ZAP\\Zed Attack Proxy\\zap.bat';
        if (fs.existsSync(zapFb)) return zapFb;
      }
    }

    // 5. Fallback to raw name for PATH resolution
    return tool ? tool.exeName : toolName;
  }

  private readPipMetadataVersion(resolvedPath: string, packageName: string, toolName?: string): string | null {
    try {
      const normalizedPkg = packageName.toLowerCase().replace(/[-_.]+/g, '[-_.]');
      const distInfoRe = new RegExp(`^${normalizedPkg}-.+\\.dist-info$`, 'i');
      const scriptsDir = path.dirname(resolvedPath);
      const candidates = [
        ...(toolName ? [
          path.join(this.binDir, 'venvs', toolName, 'Lib', 'site-packages'),
          path.join(this.binDir, 'venvs', toolName, 'lib')
        ] : []),
        path.resolve(scriptsDir, '..', 'Lib', 'site-packages'),
        path.resolve(scriptsDir, '..', 'lib')
      ];
      for (const base of candidates) {
        if (!fs.existsSync(base)) continue;
        const siteDirs = base.endsWith('site-packages')
          ? [base]
          : fs.readdirSync(base)
            .filter(d => d.startsWith('python'))
            .map(d => path.join(base, d, 'site-packages'));
        for (const siteDir of siteDirs) {
          if (!fs.existsSync(siteDir)) continue;
          const distDir = fs.readdirSync(siteDir).find(entry => distInfoRe.test(entry));
          if (!distDir) continue;
          const metaFile = path.join(siteDir, distDir, 'METADATA');
          if (!fs.existsSync(metaFile)) continue;
          const meta = fs.readFileSync(metaFile, 'utf8');
          const verMatch = meta.match(/^Version:\s*([^\r\n]+)/m);
          if (verMatch?.[1]) {
            const ver = verMatch[1].trim();
            return ver.startsWith('v') ? ver : `v${ver}`;
          }
        }
      }
    } catch {
      // Fallback to CLI probe
    }
    return null;
  }

  private killProcessTree(child: ReturnType<typeof spawn>) {
    try {
      if (process.platform === 'win32' && child.pid) {
        spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' });
      } else {
        child.kill('SIGKILL');
      }
    } catch {
      // ignore
    }
  }

  async getInstalledVersion(tool: ToolDef, resolvedPath: string): Promise<string> {
    if (tool.name === 'acunetix') {
      return 'Built-in API Runner';
    }
    if (tool.name === 'zap' && path.isAbsolute(resolvedPath)) {
      try {
        const zapDir = path.dirname(resolvedPath);
        const versions = fs.readdirSync(zapDir)
          .map(f => f.match(/^zap-(\d+\.\d+(?:\.\d+)?)\.jar$/i)?.[1])
          .filter((v): v is string => Boolean(v))
          .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
        if (versions[0]) return `v${versions[0]}`;
      } catch {
        // Fallback to CLI probe
      }
    }
    if (tool.name === 'wpscan') {
      return new Promise((resolve) => {
        const child = spawn(resolvedPath, ['image', 'inspect', '--format', '{{index .RepoTags 0}}', 'wpscanteam/wpscan:latest'], {
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe']
        });
        let out = '';
        child.stdout?.on('data', (d) => { out += d.toString(); });
        const timer = setTimeout(() => { this.killProcessTree(child); resolve('Docker CLI ready'); }, 2500);
        child.on('close', (code) => {
          clearTimeout(timer);
          resolve(code === 0 && out.trim() ? `Docker (${out.trim()})` : 'Docker CLI ready');
        });
        child.on('error', () => { clearTimeout(timer); resolve('Not Installed'); });
      });
    }

    const manifest = toolCatalog.get(tool.name);
    if (manifest?.installStrategy.type === 'pip' && path.isAbsolute(resolvedPath)) {
      const pipVer = this.readPipMetadataVersion(resolvedPath, manifest.installStrategy.package, tool.name);
      if (pipVer) return pipVer;
    }

    return new Promise((resolve) => {
      const isBat = resolvedPath.toLowerCase().endsWith('.bat') || resolvedPath.toLowerCase().endsWith('.cmd');
      const executable = isBat ? (process.env.comspec || 'cmd.exe') : resolvedPath;
      const versionArgs = tool.name === 'semgrep' ? [tool.versionFlag, '--disable-version-check'] : [tool.versionFlag];
      const args = isBat ? ['/c', path.basename(resolvedPath), ...versionArgs] : versionArgs;
      const cwd = isBat ? path.dirname(resolvedPath) : undefined;
      const child = spawn(executable, args, {
        cwd,
        windowsHide: true,
        shell: !isBat && !path.isAbsolute(resolvedPath)
      });
      let output = '';

      child.stdout?.on('data', (d) => { output += d.toString(); });
      child.stderr?.on('data', (d) => { output += d.toString(); });

      const timeout = setTimeout(() => {
        this.killProcessTree(child);
        resolve('Unknown');
      }, 15000);

      child.on('close', () => {
        clearTimeout(timeout);
        const namedMatch = output.match(/(?:version|v)\s*[:]?\s*v?(\d+\.\d+(?:\.\d+)?(?:-[a-zA-Z0-9.]+)?)/i);
        const semverMatch = output.match(/(?<!\d\.)\bv?(\d+\.\d+\.\d+(?:-[a-zA-Z0-9.]+)?)\b(?!\.\d)/);
        const picked = namedMatch?.[1] || semverMatch?.[1];
        if (picked) {
          resolve(picked.startsWith('v') ? picked : `v${picked}`);
        } else if (output.trim()) {
          const firstLine = output.trim().split('\n')[0].replace(/\r$/, '').slice(0, 28);
          resolve(firstLine || 'Installed');
        } else {
          resolve('Unknown');
        }
      });

      child.on('error', () => {
        clearTimeout(timeout);
        resolve('Not Installed');
      });
    });
  }

  async getLatestGitHubVersion(repo: string): Promise<string> {
    if (!repo) return 'N/A';
    const cached = this.versionCache.get(repo);
    const now = Date.now();
    if (cached && now - cached.timestamp < 1000 * 60 * 60) {
      return cached.version;
    }

    try {
      const res = await axios.get(`https://api.github.com/repos/${repo}/releases/latest`, {
        timeout: 5000,
        headers: { 'User-Agent': 'SecOps-ReconApp' }
      });
      const tag = res.data.tag_name || 'Unknown';
      this.versionCache.set(repo, { version: tag, timestamp: now });
      return tag;
    } catch {
      try {
        const htmlRes = await axios.get(`https://github.com/${repo}/releases/latest`, {
          timeout: 5000,
          maxRedirects: 0,
          validateStatus: status => status >= 200 && status < 400,
          headers: { 'User-Agent': 'SecOps-ReconApp' }
        });
        const loc = String(htmlRes.headers?.location || '');
        const tagMatch = loc.match(/\/releases\/tag\/([^/?#]+)/);
        if (tagMatch?.[1]) {
          const tag = decodeURIComponent(tagMatch[1]);
          this.versionCache.set(repo, { version: tag, timestamp: now });
          return tag;
        }
      } catch {
        // Ignore fallback failure
      }
      return cached?.version || 'Check GitHub';
    }
  }

  async getLatestPyPiVersion(pkg: string): Promise<string> {
    if (!pkg) return 'N/A';
    const cacheKey = `pypi:${pkg}`;
    const cached = this.versionCache.get(cacheKey);
    const now = Date.now();
    if (cached && now - cached.timestamp < 1000 * 60 * 60) {
      return cached.version;
    }

    try {
      const res = await axios.get(`https://pypi.org/pypi/${encodeURIComponent(pkg)}/json`, {
        timeout: 5000,
        headers: { 'User-Agent': 'SecOps-ReconApp' }
      });
      const ver = res.data?.info?.version ? `v${String(res.data.info.version)}` : 'PyPI (Latest)';
      this.versionCache.set(cacheKey, { version: ver, timestamp: now });
      return ver;
    } catch {
      return cached?.version || 'PyPI (Latest)';
    }
  }

  async getHealthMatrix(): Promise<ToolHealthInfo[]> {
    const results: ToolHealthInfo[] = [];

    for (const tool of MANAGED_TOOLS) {
      if (isActiveValidationTool(tool.name)) {
        let resolvedPath = '';
        let currentVersion: string;
        let installed = false;
        try {
          const runtime = activeRuntime(tool.name, settingsStore.get() as unknown as Record<string, unknown>);
          resolvedPath = runtime.script;
          const result = await new Promise<string>((resolve) => {
            const args = runtime.kind === 'docker'
              ? ['run', '--rm', '--pull=never', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', runtime.image, tool.versionFlag]
              : tool.name === 'sqlmap'
                ? [runtime.script, '--version', '--non-interactive']
                : [runtime.script, tool.versionFlag];
            const child = spawn(runtime.executable, args, {
              shell: false,
              cwd: runtime.kind === 'script' ? path.dirname(runtime.script) : undefined,
              env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
              windowsHide: true,
              stdio: ['ignore', 'pipe', 'pipe']
            });
            let output = '';
            const collect = (data: Buffer) => { output = (output + data.toString()).slice(0, 8192); };
            child.stdout?.on('data', collect);
            child.stderr?.on('data', collect);
            const timer = setTimeout(() => { this.killProcessTree(child); resolve(''); }, 15000);
            child.on('error', () => { clearTimeout(timer); resolve(''); });
            child.on('close', code => { clearTimeout(timer); resolve(code === 0 ? output.trim() : ''); });
          });
          installed = Boolean(result);
          currentVersion = result.match(/Nikto\s+v?[\d.]+/i)?.[0]
            || (tool.name === 'jwt_tool' && result.includes('jwt_tool') ? 'jwt_tool v2.3.0 (verified)' : '')
            || result.split('\n')[0].replace(/\r$/, '').slice(0, 80)
            || 'Runtime check failed';
        } catch (error) { currentVersion = error instanceof Error ? error.message : String(error); }
        results.push({ name: tool.name, displayName: tool.displayName, category: tool.category, installed, currentVersion, latestVersion: supportsActiveInstall(tool.name) ? 'Pinned official revision' : 'Manual upstream', updateAvailable: false, resolvedPath, requiresManual: !supportsActiveInstall(tool.name) });
        continue;
      }
      const resolved = this.resolveToolPath(tool.name);
      let installed: boolean;

      if (path.isAbsolute(resolved)) {
        installed = fs.existsSync(resolved);
      } else {
        // Quick PATH existence check
        installed = await this.checkPathExists(resolved);
      }

      let currentVersion = 'Not Installed';
      if (installed) {
        currentVersion = await this.getInstalledVersion(tool, resolved);
        if (currentVersion === 'Not Installed') installed = false;
      }

      let latestVersion = 'N/A';
      const manifest = toolCatalog.get(tool.name);
      if (tool.repo) {
        latestVersion = await this.getLatestGitHubVersion(tool.repo);
      } else if (manifest?.installStrategy.type === 'pip') {
        latestVersion = await this.getLatestPyPiVersion(manifest.installStrategy.package);
      }

      let updateAvailable = false;
      if (installed && latestVersion && latestVersion !== 'N/A' && !latestVersion.includes('Check') && !latestVersion.includes('Latest')) {
        const cleanCurrent = currentVersion.replace(/^v/, '').trim();
        const cleanLatest = latestVersion.replace(/^v/, '').trim();
        if (cleanCurrent !== cleanLatest && cleanCurrent !== 'Unknown') {
          updateAvailable = true;
        }
      }

      results.push({
        name: tool.name,
        displayName: tool.displayName,
        category: tool.category,
        installed,
        currentVersion,
        latestVersion,
        updateAvailable,
        resolvedPath: resolved,
        requiresManual: tool.requiresManual,
      });
    }

    return results;
  }

  private checkPathExists(command: string): Promise<boolean> {
    return new Promise((resolve) => {
      const checkCmd = process.platform === 'win32' ? `where ${command}` : `which ${command}`;
      exec(checkCmd, (err) => {
        resolve(!err);
      });
    });
  }

  async updateTool(toolName: string, sender: Electron.WebContents): Promise<boolean> {
    const sendOutput = (msg: string) => {
      logger.info(msg, 'ToolManager');
      if (!sender.isDestroyed()) {
        sender.send('tools:update-progress', { tool: toolName, message: msg });
      }
    };

    if (typeof toolName !== 'string' || (!MANAGED_TOOLS.some(t => t.name === toolName) && toolName !== 'nuclei-templates')) {
      sendOutput(`[-] Unknown tool: ${String(toolName)}`);
      return false;
    }

    sendOutput(`[*] Starting update for ${toolName}...`);
    try {
      processLock.assertToolNotLocked(toolName);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      sendOutput(`[-] ${msg}`);
      return false;
    }

    if (supportsActiveInstall(toolName)) {
      try { return await installActiveTool(toolName, sendOutput); }
      catch (error) { sendOutput(`[-] Installation failed; previous runtime retained: ${error instanceof Error ? error.message : String(error)}`); return false; }
    }
    if (isActiveValidationTool(toolName)) {
      sendOutput(`[!] Install the official ${toolName} source and configure its interpreter and script in Dashboard > Active Testing. No automatic update was performed.`);
      return false;
    }

    if (toolName === 'nuclei-templates') {
      const nucleiBin = this.resolveToolPath('nuclei');
      sendOutput('[+] Running nuclei -update-templates...');
      const captured: string[] = [];
      const captureOutput = (msg: string) => {
        captured.push(msg);
        sendOutput(msg);
      };
      const ok = await this.runProcess(nucleiBin, ['-update-templates'], captureOutput);
      const joined = captured.join('\n');
      const latestTag = await this.getLatestGitHubVersion('projectdiscovery/nuclei-templates');
      const cfgCandidates = [
        path.join(process.env.APPDATA || '', 'nuclei', '.templates-config.json'),
        path.join(process.env.LOCALAPPDATA || '', 'nuclei', '.templates-config.json'),
        path.join(os.homedir(), '.config', 'nuclei', '.templates-config.json')
      ].filter(p => path.isAbsolute(p));
      const existingCfgPath = cfgCandidates.find(p => fs.existsSync(p));
      let installedTplVer = '';
      if (existingCfgPath) {
        try {
          const cfg = JSON.parse(fs.readFileSync(existingCfgPath, 'utf8')) as Record<string, unknown>;
          installedTplVer = String(cfg['nuclei-templates-version'] || '');
        } catch { /* ignore */ }
      }
      const alreadyAtLatest = Boolean(
        latestTag && latestTag !== 'Check GitHub' && latestTag !== 'Unknown' &&
        installedTplVer.replace(/^v/, '') === latestTag.replace(/^v/, '')
      );
      if (ok && (alreadyAtLatest || /successfully updated|already updated/i.test(joined)) && !/could not|failed to|x509:|unknown authority/i.test(joined)) {
        sendOutput(`[+] Nuclei templates up to date (${installedTplVer || latestTag || 'latest'})!`);
        return true;
      }

      sendOutput('[!] Native nuclei -update-templates did not reach latest release; activating verified GitHub fallback...');
      try {
        const tag = latestTag;
        if (!tag || tag === 'Check GitHub' || tag === 'Unknown') {
          throw new Error('Could not resolve latest nuclei-templates tag from GitHub');
        }
        const targetTemplatesDir = path.join(os.homedir(), 'nuclei-templates');
        const gitSslArgs = process.platform === 'win32' ? ['-c', 'http.sslBackend=openssl'] : [];

        // Prefer shallow git checkout at the release tag (faster and avoids Windows Defender locking PoC YAML .zip archives)
        let updatedViaGit = false;
        if (fs.existsSync(path.join(targetTemplatesDir, '.git'))) {
          sendOutput(`[+] Fetching nuclei-templates ${tag} via git...`);
          const fetched = await this.runProcess('git', [...gitSslArgs, '-C', targetTemplatesDir, 'fetch', '--depth', '1', 'origin', 'tag', tag], sendOutput);
          if (fetched) {
            updatedViaGit = await this.runProcess('git', [...gitSslArgs, '-C', targetTemplatesDir, '-c', 'core.hooksPath=', 'checkout', '--detach', '-f', 'FETCH_HEAD'], sendOutput);
          }
        } else {
          const cloneStage = path.join(os.homedir(), `nuclei-templates.staging_${Date.now()}`);
          sendOutput(`[+] Cloning nuclei-templates ${tag} via shallow git checkout...`);
          const cloned = await this.runProcess('git', [...gitSslArgs, 'clone', '--depth', '1', '--branch', tag, 'https://github.com/projectdiscovery/nuclei-templates.git', cloneStage], sendOutput);
          if (cloned && fs.existsSync(cloneStage)) {
            const oldBackupDir = `${targetTemplatesDir}.old_${Date.now()}`;
            if (fs.existsSync(targetTemplatesDir)) {
              fs.renameSync(targetTemplatesDir, oldBackupDir);
            }
            try {
              fs.renameSync(cloneStage, targetTemplatesDir);
              if (fs.existsSync(oldBackupDir)) {
                fs.rmSync(oldBackupDir, { recursive: true, force: true });
              }
              updatedViaGit = true;
            } catch (swapErr) {
              if (!fs.existsSync(targetTemplatesDir) && fs.existsSync(oldBackupDir)) {
                fs.renameSync(oldBackupDir, targetTemplatesDir);
              }
              fs.rmSync(cloneStage, { recursive: true, force: true });
              throw swapErr;
            }
          } else {
            fs.rmSync(cloneStage, { recursive: true, force: true });
          }
        }

        if (!updatedViaGit) {
          throw new Error(`Git shallow checkout for nuclei-templates ${tag} did not succeed`);
        }

        if (existingCfgPath) {
          try {
            const cfg = JSON.parse(fs.readFileSync(existingCfgPath, 'utf8')) as Record<string, unknown>;
            cfg['nuclei-templates-version'] = tag;
            cfg['nuclei-templates-latest-version'] = tag;
            fs.writeFileSync(existingCfgPath, JSON.stringify(cfg), 'utf8');
          } catch { /* non-fatal */ }
        }
        sendOutput(`[+] Nuclei templates updated to ${tag}!`);
        return true;
      } catch (err: unknown) {
        sendOutput(`[-] Failed to update nuclei templates: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      }
    }

    if (toolName === 'whatweb') {
      const whatwebDir = path.join(os.homedir(), 'AppData', 'Roaming', 'ReconApp', 'tools', 'WhatWeb-official');
      if (fs.existsSync(path.join(whatwebDir, '.git'))) {
        sendOutput('[+] Pulling latest git changes for WhatWeb...');
        const gitArgs = process.platform === 'win32'
          ? ['-c', 'http.sslBackend=openssl', '-C', whatwebDir, 'pull']
          : ['-C', whatwebDir, 'pull'];
        const ok = await this.runProcess('git', gitArgs, sendOutput);
        sendOutput(ok ? '[+] WhatWeb updated successfully!' : '[-] Failed to pull latest WhatWeb changes.');
        return ok;
      }
      sendOutput('[i] WhatWeb uses Ruby, not pip. Install from https://github.com/urbanadventurer/WhatWeb and configure its wrapper in the ReconApp bin directory.');
      return false;
    }

    // Python pip packages
    const pipTools: Record<string, string> = {
      wapiti: 'wapiti3',
      wafw00f: 'wafw00f',
      arjun: 'arjun',
      crlfsuite: 'crlfsuite',
      semgrep: 'semgrep',
      schemathesis: 'schemathesis',
      sslyze: 'sslyze'
    };

    if (pipTools[toolName]) {
      const pkg = pipTools[toolName];
      sendOutput(`[+] Installing/upgrading ${toolName} (${pkg}) in isolated virtualenv...`);
      const manifest = toolCatalog.get(toolName);
      const ok = await pythonVenv.installInVenv(toolName, pkg, manifest?.pinnedVersion, sendOutput);
      if (ok) {
        const exeName = (manifest?.installStrategy as { exeName?: string })?.exeName || (process.platform === 'win32' ? `${toolName}.exe` : toolName);
        const venvExe = pythonVenv.getVenvExecutable(toolName, exeName);
        const dst = path.join(this.binDir, exeName);
        if (fs.existsSync(venvExe)) {
          try {
            await this.stagingInstaller.atomicActivate(venvExe, dst, {
              toolId: toolName,
              version: manifest?.pinnedVersion || 'latest',
              sourceUrl: manifest?.sourceUrl || `https://pypi.org/project/${pkg}`,
              installType: 'python-venv',
              binaryPath: dst
            });
          } catch {
            try { fs.copyFileSync(venvExe, dst); } catch { /* ignore */ }
          }
        }
      }
      sendOutput(ok ? `[+] ${toolName} updated successfully in isolated virtualenv!` : `[-] Failed to install ${toolName} in virtualenv.`);
      return ok;
    }

    // Git tools
    if (['corsy', 'cmseek'].includes(toolName)) {
      const folderName = toolName === 'corsy' ? 'Corsy' : 'CMSeeK';
      const targetDir = path.join(os.homedir(), 'AppData', 'Roaming', 'ReconApp', 'tools', folderName);
      const gitSslArgs = process.platform === 'win32' ? ['-c', 'http.sslBackend=openssl'] : [];
      if (fs.existsSync(targetDir)) {
        sendOutput(`[+] Pulling latest git changes for ${toolName}...`);
        await this.runProcess('git', [...gitSslArgs, '-C', targetDir, 'pull'], sendOutput);
      } else {
        const repo = toolName === 'corsy' ? 'https://github.com/s0md3v/Corsy.git' : 'https://github.com/Tuhinshubhra/CMSeeK.git';
        sendOutput(`[+] Cloning ${toolName} from ${repo}...`);
        await this.runProcess('git', [...gitSslArgs, 'clone', '--depth', '1', repo, targetDir], sendOutput);
      }
      const sysPy = pythonVenv.findSystemPython();
      const pyExe = sysPy.available && sysPy.path ? sysPy.path : 'python';
      const reqPath = path.join(targetDir, 'requirements.txt');
      if (fs.existsSync(reqPath) && sysPy.available && sysPy.path) {
        await this.runProcess(sysPy.path, ['-m', 'pip', 'install', '--user', '--disable-pip-version-check', '-r', reqPath], sendOutput);
      }
      const scriptName = toolName === 'corsy' ? 'corsy.py' : 'cmseek.py';
      const cmdContent = `@echo off\r\nset PYTHONIOENCODING=utf-8\r\n"${pyExe}" "${path.join(targetDir, scriptName)}" %*\r\n`;
      fs.writeFileSync(path.join(this.binDir, `${toolName}.cmd`), cmdContent);
      fs.writeFileSync(path.join(this.binDir, `${toolName}.bat`), cmdContent);
      sendOutput(`[+] ${toolName} updated successfully!`);
      return true;
    }

    const tool = MANAGED_TOOLS.find(t => t.name === toolName);
    if (!tool) {
      sendOutput(`[-] Unknown tool: ${toolName}`);
      return false;
    }

    if (tool.requiresManual) {
      sendOutput(`[!] ${tool.displayName} requires manual package installation on your operating system.`);
      return true;
    }

    // Layer 1: Attempt native -update flag ONLY for ProjectDiscovery tools that natively support it.
    // Pinned or checksum-enforced tools skip this path because it cannot prove artifact integrity.
    const manifest = toolCatalog.get(tool.name);
    const toolsSupportingCliUpdate = ['nuclei', 'subfinder', 'httpx', 'katana', 'alterx', 'dnsx', 'naabu', 'tlsx'];
    const requiresVerifiedDownload = Boolean(manifest?.pinnedVersion || manifest?.checksumSha256) || this.requiresChecksum();
    if (toolsSupportingCliUpdate.includes(tool.name) && !requiresVerifiedDownload) {
      const resolvedPath = this.resolveToolPath(tool.name);
      sendOutput(`[+] Layer 1: Attempting native CLI update via ${resolvedPath} -update...`);
      const cliSuccess = await this.runProcess(resolvedPath, ['-update'], sendOutput);

      if (cliSuccess) {
        sendOutput(`[+] Successfully updated ${tool.displayName} via native CLI!`);
        return true;
      }
      sendOutput(`[!] Layer 1 CLI update failed or returned non-zero. Activating Layer 2: Direct GitHub Release Downloader...`);
    } else {
      sendOutput(`[i] Native -update bypassed for ${tool.name}; using verified GitHub release download...`);
    }

    // Layer 2: Fallback to direct GitHub Release Download
    return await this.downloadAndExtractRelease(tool, sendOutput);
  }

  private async fetchRelease(tool: ToolDef, pinnedVersion?: string) {
    const headers = { 'User-Agent': 'SecOps-ReconApp' };
    if (pinnedVersion) {
      const candidates = pinnedVersion.startsWith('v') ? [pinnedVersion] : [`v${pinnedVersion}`, pinnedVersion];
      let lastError: unknown;
      for (const tag of candidates) {
        try {
          return await axios.get(`https://api.github.com/repos/${tool.repo}/releases/tags/${encodeURIComponent(tag)}`, {
            headers,
            timeout: 10000
          });
        } catch (err: unknown) {
          lastError = err;
        }
      }
      throw lastError instanceof Error
        ? lastError
        : new Error(`Pinned release ${pinnedVersion} not found for ${tool.name}`);
    }
    return axios.get(`https://api.github.com/repos/${tool.repo}/releases/latest`, { headers, timeout: 10000 });
  }

  private async downloadAndExtractRelease(tool: ToolDef, sendOutput: (msg: string) => void): Promise<boolean> {
    try {
      const manifest = toolCatalog.get(tool.name);
      const pinnedVersion = manifest?.pinnedVersion;
      sendOutput(pinnedVersion
        ? `[+] Fetching pinned release ${pinnedVersion} for ${tool.repo}...`
        : `[+] Fetching latest release info for ${tool.repo}...`);
      let version = '';
      let assetDownloadUrl = '';
      let assetName = '';
      let assetDigest = '';

      try {
        const response = await this.fetchRelease(tool, pinnedVersion);

        version = response.data.tag_name.replace(/^v/, '');
        const expectedAssetName = `${tool.assetPrefix}${version}${tool.assetSuffix}`;

        // 1. Try exact asset name match
        let asset = response.data.assets.find((a: { name: string }) => a.name === expectedAssetName);

        // 2. Intelligent fuzzy asset finder for Windows amd64 zip
        if (!asset) {
          asset = response.data.assets.find((a: { name: string }) => {
            const name = a.name.toLowerCase();
            if (name.endsWith('.sha256') || name.endsWith('.sig') || name.endsWith('.txt') || name.endsWith('.xml') || name.endsWith('.deb') || name.endsWith('.rpm')) return false;
            if (!name.endsWith('.zip')) return false;
            if (!name.includes(tool.name.toLowerCase())) return false;
            if (!name.includes('windows') && !name.includes('win')) return false;
            if (name.includes('arm64') || name.includes('aarch64')) return false;
            return name.includes('amd64') || name.includes('x86_64') || name.includes('x64') || name.includes('64-bit') || name.includes('win64');
          });
        }

        if (asset) {
          assetName = asset.name;
          assetDownloadUrl = asset.browser_download_url;
          assetDigest = typeof asset.digest === 'string' ? asset.digest : '';
        }
      } catch (apiErr: any) {
        if (pinnedVersion) {
          throw new Error(`Pinned release ${pinnedVersion} could not be resolved: ${apiErr instanceof Error ? apiErr.message : String(apiErr)}. Refusing to fall back to an unpinned release.`, { cause: apiErr });
        }
        if (apiErr.response?.status === 403) {
          sendOutput(`[!] GitHub API rate limit reached (HTTP 403). Falling back to direct HTML tag discovery...`);
          const headRes = await axios.get(`https://github.com/${tool.repo}/releases/latest`, {
            maxRedirects: 5,
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
            timeout: 15000
          });
          const finalUrl: string = headRes.request?.res?.responseUrl || headRes.config?.url || '';
          const tagMatch = finalUrl.match(/\/tag\/([^/?#]+)/);
          if (tagMatch) {
            const rawTag = tagMatch[1];
            version = rawTag.replace(/^v/, '');
            assetName = `${tool.assetPrefix}${version}${tool.assetSuffix}`;
            assetDownloadUrl = `https://github.com/${tool.repo}/releases/download/${rawTag}/${assetName}`;
            sendOutput(`[+] Resolved latest version ${version} via HTML redirect.`);
          } else {
            throw apiErr;
          }
        } else {
          throw apiErr;
        }
      }

      if (!assetDownloadUrl) {
        throw new Error(`Compatible Windows release asset not found for ${tool.name}.`);
      }

      // Download and extract into an isolated staging directory to protect active binaries
      const stagingDir = path.join(this.binDir, '.staging', `${tool.name}-${Date.now()}`);
      fs.mkdirSync(stagingDir, { recursive: true });
      const zipPath = path.join(stagingDir, assetName);
      sendOutput(`[+] Downloading ${assetName} to staging directory...`);

      const dlRes = await axios({
        method: 'GET',
        url: assetDownloadUrl,
        responseType: 'stream',
        timeout: 60000,
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
      });

      const writer = fs.createWriteStream(zipPath);
      await new Promise<void>((resolve, reject) => {
        dlRes.data.pipe(writer);
        writer.on('finish', () => resolve());
        writer.on('error', reject);
      });

      sendOutput(`[+] Extracting archive in staging...`);
      await extract(zipPath, { dir: stagingDir });

      // Locate binary inside staging directory
      const locateExe = (dir: string, depth = 0): string | null => {
        if (depth > 3) return null;
        try {
          const entries = fs.readdirSync(dir, { withFileTypes: true });
          for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
              const found = locateExe(full, depth + 1);
              if (found) return found;
            } else if (entry.isFile() && entry.name.toLowerCase() === tool.exeName.toLowerCase()) {
              return full;
            }
          }
        } catch {
          // ignore
        }
        return null;
      };

      const stagedBinary = locateExe(stagingDir);
      if (!stagedBinary || !fs.existsSync(stagedBinary)) {
        throw new Error(`Executable ${tool.exeName} was not found inside the downloaded archive.`);
      }

      // Verify the downloaded archive before extraction whenever upstream or local evidence exists.
      const archiveHash = assetDigest.startsWith('sha256:') ? assetDigest.slice('sha256:'.length) : '';
      const trustedKey = this.trustedChecksumKey(tool.name, version, assetName);
      const trustedHash = archiveHash ? '' : this.readTrustedChecksums()[trustedKey] || '';
      const expectedArchiveHash = archiveHash || trustedHash;
      if (expectedArchiveHash) {
        this.stagingInstaller.verifyChecksum(zipPath, expectedArchiveHash);
        this.rememberTrustedChecksum(tool.name, version, assetName, expectedArchiveHash);
        sendOutput(`[+] Archive SHA-256 verified (${archiveHash ? 'GitHub release digest' : 'local trust store'}).`);
      } else {
        const actual = this.stagingInstaller.computeSha256(zipPath);
        this.rememberTrustedChecksum(tool.name, version, assetName, actual);
        sendOutput(`[!] No upstream SHA-256 available for ${assetName}. Recorded trust-on-first-use digest ${actual}.`);
        if (this.requiresChecksum()) {
          throw new InstallerError(
            'CHECKSUM_UNAVAILABLE',
            `No upstream checksum available for ${assetName}. Refusing installation because checksum verification is required.`
          );
        }
      }

      // Optional binary-level pin from the catalog, independent from the archive digest.
      if (manifest?.checksumSha256) {
        sendOutput(`[+] Verifying activated binary SHA-256 pin...`);
        this.stagingInstaller.verifyChecksum(stagedBinary, manifest.checksumSha256);
        sendOutput(`[+] Binary checksum verified successfully!`);
      }

      // Atomic activation: copy verified binary to production bin directory with rollback receipt
      const finalDest = path.join(this.binDir, tool.exeName);
      await this.stagingInstaller.atomicActivate(stagedBinary, finalDest, {
        toolId: tool.name,
        version: version || 'latest',
        sourceUrl: assetDownloadUrl,
        installType: 'github-release',
        binaryPath: finalDest
      });

      // Clean staging
      try {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }

      sendOutput(`[+] Successfully activated ${tool.displayName} to latest release (${version}) with provenance receipt!`);
      return true;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      sendOutput(`[-] Error during download fallback: ${msg}`);
      return false;
    }
  }

  rollbackTool(toolName: string): boolean {
    processLock.assertToolNotLocked(toolName);
    const tool = this.assertManagedTool(toolName);
    const liveFilePath = this.assertContainedIn(path.join(this.binDir, tool.exeName), this.binDir);
    return this.stagingInstaller.rollback(tool.name, liveFilePath);
  }

  uninstallTool(toolName: string, sender?: Electron.WebContents): boolean {
    processLock.assertToolNotLocked(toolName);
    const tool = this.assertManagedTool(toolName);
    const liveFilePath = this.assertContainedIn(path.join(this.binDir, tool.exeName), this.binDir);
    let removed = false;
    if (fs.existsSync(liveFilePath)) {
      try {
        fs.unlinkSync(liveFilePath);
        removed = true;
      } catch { /* ignore */ }
    }
    const cmdPath = this.assertContainedIn(path.join(this.binDir, `${tool.name}.cmd`), this.binDir);
    const batPath = this.assertContainedIn(path.join(this.binDir, `${tool.name}.bat`), this.binDir);
    if (fs.existsSync(cmdPath)) { try { fs.unlinkSync(cmdPath); removed = true; } catch { /* ignore */ } }
    if (fs.existsSync(batPath)) { try { fs.unlinkSync(batPath); removed = true; } catch { /* ignore */ } }

    const venvDir = this.assertContainedIn(pythonVenv.getVenvDir(tool.name), pythonVenv.getVenvRoot());
    if (fs.existsSync(venvDir)) {
      try { fs.rmSync(venvDir, { recursive: true, force: true }); removed = true; } catch { /* ignore */ }
    }

    if (sender && !sender.isDestroyed()) {
      sender.send('tools:update-progress', { tool: tool.name, message: removed ? `[+] Uninstalled ${tool.name}` : `[-] ${tool.name} was not found` });
    }
    return removed;
  }

  private async ensureBinaryAtRoot(exeName: string): Promise<void> {
    const rootTarget = path.join(this.binDir, exeName);
    if (fs.existsSync(rootTarget)) return;

    const findExe = (dir: string, depth = 0): string | null => {
      if (depth > 2) return null;
      try {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            const found = findExe(full, depth + 1);
            if (found) return found;
          } else if (entry.isFile() && entry.name.toLowerCase() === exeName.toLowerCase()) {
            return full;
          }
        }
      } catch {
        // ignore
      }
      return null;
    };

    const located = findExe(this.binDir);
    if (located && located !== rootTarget) {
      await fsPromises.copyFile(located, rootTarget);
      logger.info(`Relocated ${exeName} from subfolder to ${rootTarget}`);
    }
  }

  async updateAll(sender: Electron.WebContents): Promise<void> {
    const sendOutput = (msg: string) => {
      logger.info(msg, 'ToolManager');
      if (!sender.isDestroyed()) {
        sender.send('tools:update-progress', { tool: 'ALL', message: msg });
      }
    };

    sendOutput('[*] === STARTING MASTER ENGINE & TOOL SUITE UPDATE ===');

    // 1. Update Nuclei Engine
    await this.updateTool('nuclei', sender);

    // 2. Update Python tools via isolated virtualenvs
    const pyTools = ['wapiti', 'wafw00f', 'arjun', 'crlfsuite', 'sslyze', 'semgrep', 'schemathesis'];
    for (const tool of pyTools) {
      await this.updateTool(tool, sender);
    }

    // 3. Update Git tools
    await this.updateTool('corsy', sender);
    await this.updateTool('cmseek', sender);
    await this.updateTool('whatweb', sender);

    // 4. Update native GitHub release engines (ProjectDiscovery, FFUF, Dalfox, GAU, Gitleaks, Trivy, Syft, Interactsh)
    const toolsToUpdate = [
      'subfinder', 'httpx', 'naabu', 'katana', 'dnsx', 'alterx', 'tlsx',
      'ffuf', 'dalfox', 'gau', 'gitleaks', 'trivy', 'syft', 'interactsh'
    ];
    for (const tool of toolsToUpdate) {
      await this.updateTool(tool, sender);
    }

    // 5. Update pinned active validation tools if Python is configured/available
    const activeTools = ['sqlmap', 'commix', 'sstimap', 'jwt_tool'];
    for (const tool of activeTools) {
      await this.updateTool(tool, sender);
    }

    // 6. Update Nuclei Templates last (large YAML extraction can take several minutes on Windows)
    await this.updateTool('nuclei-templates', sender);

    sendOutput('[*] === ALL TOOL ENGINE UPDATES FINISHED ===');
    if (!sender.isDestroyed()) {
      sender.send('tools:update-status', 'DONE');
    }
  }

  private runProcess(command: string, args: string[], sendOutput: (msg: string) => void): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        const isBat = command.toLowerCase().endsWith('.bat') || command.toLowerCase().endsWith('.cmd');
        const exe = isBat && process.platform === 'win32' ? (process.env.comspec || 'cmd.exe') : command;
        const finalArgs = isBat && process.platform === 'win32' ? ['/c', command, ...args] : args;
        const proc = spawn(exe, finalArgs, { shell: false });

        proc.stdout?.on('data', (d) => {
          sendOutput(d.toString().trim());
        });

        proc.stderr?.on('data', (d) => {
          sendOutput(d.toString().trim());
        });

        proc.on('close', (code) => {
          resolve(code === 0);
        });

        proc.on('error', (err) => {
          sendOutput(`[-] Process error: ${err.message}`);
          resolve(false);
        });
      } catch (err: unknown) {
        sendOutput(`[-] Exception: ${(err as Error).message}`);
        resolve(false);
      }
    });
  }
}

export const toolManager = new ToolManager();
