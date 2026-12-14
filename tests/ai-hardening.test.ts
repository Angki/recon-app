import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boundChatHistory } from '../electron/services/aiService';
import { dbService } from '../electron/services/database';
import { reportService } from '../electron/services/reportService';

test('chat history is bounded by turns and character budget', () => {
  const history = Array.from({ length: 12 }, (_, index) => ({
    role: (index % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: `m${index}-` + 'x'.repeat(100)
  }));

  const bounded = boundChatHistory(history, 6, 300);
  assert.ok(bounded.length <= 6);
  assert.ok(bounded.length >= 1);
  assert.ok(bounded[bounded.length - 1].content.startsWith('m11-'));
  assert.ok(bounded.every(message => !message.content.startsWith('m0-')));
  assert.ok(bounded.reduce((total, message) => total + message.content.length, 0) <= 300);
});

test('reports include the latest AI analysis persisted in the database', async () => {
  const scanId = 'ai-report-scan';
  dbService.insertScan(scanId, 'https://ai.example.com', 'COMPLETED', new Date().toISOString(), { tools: ['nuclei'] });
  dbService.insertFinding(scanId, 'nuclei', {
    id: 'ai-finding',
    name: 'Sample finding',
    severity: 'medium',
    url: 'https://ai.example.com/login'
  });
  dbService.insertAiAnalysis({
    id: 'ai-analysis-1',
    scanId,
    preset: 'executive',
    provider: 'ollama',
    model: 'qwen2.5:7b',
    analysisText: 'Executive summary persisted in SQLite.'
  });

  const report = await reportService.compileReportData(scanId);
  assert.equal(report.aiAnalysis, 'Executive summary persisted in SQLite.');
  assert.equal(report.findings.length, 1);
});
