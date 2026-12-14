import { toolCatalog } from '../electron/services/catalog';
import { toolManager } from '../electron/services/toolManager';
import { logger } from '../electron/services/logger';

async function main() {
  console.log('====================================================');
  console.log(' SecOps Recon App - Automated Tool Dependency Setup ');
  console.log('====================================================\n');

  const tools = toolCatalog.getAll();
  console.log(`[+] Total tools registered in catalog: ${tools.length}`);

  // Fake sender for ToolManager update callbacks
  const dummySender: any = {
    isDestroyed: () => false,
    send: (_channel: string, data: any) => {
      if (data?.message) {
        console.log(`  ${data.message}`);
      }
    }
  };

  const autoInstallable = tools.filter(t => {
    if (t.isCommercial || t.requiresManual) return false;
    if (t.id === 'nmap' || t.id === 'zap' || t.id === 'whatweb' || t.id === 'wpscan' || t.id === 'acunetix') return false;
    return true;
  });

  console.log(`[+] Auto-installable tools found: ${autoInstallable.length}`);
  console.log(`[+] Target bin directory: ${toolManager.getBinDir()}\n`);

  const results: Record<string, { success: boolean; error?: string }> = {};

  for (const tool of autoInstallable) {
    console.log(`\n----------------------------------------------------`);
    console.log(`[*] Processing: ${tool.displayName} (${tool.id})`);
    console.log(`----------------------------------------------------`);
    try {
      const ok = await toolManager.updateTool(tool.id, dummySender);
      results[tool.id] = { success: ok };
      if (ok) {
        console.log(`[✓] SUCCESS: ${tool.displayName}`);
      } else {
        console.log(`[!] SKIPPED/FAILED: ${tool.displayName}`);
      }
    } catch (err: any) {
      console.error(`[-] ERROR installing ${tool.id}:`, err?.message || err);
      results[tool.id] = { success: false, error: err?.message || String(err) };
    }
  }

  // Active validation tools (sqlmap, commix, sstimap, jwt_tool)
  const activeTools = ['sqlmap', 'commix', 'sstimap', 'jwt_tool'];
  for (const toolId of activeTools) {
    if (results[toolId]?.success) continue;
    console.log(`\n----------------------------------------------------`);
    console.log(`[*] Installing Active Testing Tool: ${toolId}`);
    console.log(`----------------------------------------------------`);
    try {
      const ok = await toolManager.updateTool(toolId, dummySender);
      results[toolId] = { success: ok };
    } catch (err: any) {
      console.error(`[-] ERROR installing active tool ${toolId}:`, err?.message || err);
      results[toolId] = { success: false, error: err?.message || String(err) };
    }
  }

  console.log('\n====================================================');
  console.log(' Tool Health Matrix Summary:');
  console.log('====================================================');
  const matrix = await toolManager.getHealthMatrix();
  for (const m of matrix) {
    const status = m.installed ? `[INSTALLED] ${m.currentVersion}` : `[NOT INSTALLED]`;
    console.log(`${m.name.padEnd(16)} : ${status.padEnd(28)} -> ${m.resolvedPath || 'None'}`);
  }
}

main().catch(err => {
  console.error('Fatal setup error:', err);
  process.exit(1);
});
