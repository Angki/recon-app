import os from 'os';
import { logger } from './logger';
import { dbService } from './database';

export type AuditOutcome = 'SUCCESS' | 'FAILURE' | 'DENIED';

export interface AuditEventInput {
  action: string;
  category: string;
  target?: string;
  outcome?: AuditOutcome;
  actor?: string;
  details?: Record<string, unknown>;
}

export interface AuditEvent {
  id: number;
  timestamp: string;
  category: string;
  action: string;
  actor: string;
  target?: string;
  outcome: AuditOutcome;
  details: Record<string, unknown> | null;
}

export interface AuditListResult {
  events: AuditEvent[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

const SENSITIVE_KEY = /secret|password|passwd|token|api[_-]?key|authorization|cookie|credential/i;
const MAX_DETAIL_STRING = 500;

function sanitizeValue(value: unknown, depth: number): unknown {
  if (depth > 3) return '[TRUNCATED]';
  if (typeof value === 'string') {
    return value.length > MAX_DETAIL_STRING ? `${value.slice(0, MAX_DETAIL_STRING)}…` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 20).map(entry => sanitizeValue(entry, depth + 1));
  if (typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      output[key] = SENSITIVE_KEY.test(key) ? '[REDACTED]' : sanitizeValue(entry, depth + 1);
    }
    return output;
  }
  return String(value);
}

export function sanitizeAuditDetails(details?: Record<string, unknown>): string | null {
  if (!details) return null;
  try {
    const sanitized = sanitizeValue(details, 0);
    const serialized = JSON.stringify(sanitized);
    return serialized.length > 8_000 ? JSON.stringify({ truncated: true, preview: serialized.slice(0, 8_000) }) : serialized;
  } catch {
    return JSON.stringify({ note: 'Audit details could not be serialized.' });
  }
}

function localActor(): string {
  try {
    return os.userInfo().username || 'operator';
  } catch {
    return 'operator';
  }
}

export class AuditService {
  record(input: AuditEventInput): void {
    try {
      const stmt = dbService.getRawDatabase().prepare(`
        INSERT INTO audit_events (timestamp, category, action, actor, target, outcome, detailsJson)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      stmt.run(
        new Date().toISOString(),
        input.category.slice(0, 80),
        input.action.slice(0, 120),
        (input.actor || localActor()).slice(0, 120),
        input.target ? input.target.slice(0, 500) : null,
        input.outcome || 'SUCCESS',
        sanitizeAuditDetails(input.details)
      );
    } catch (error: unknown) {
      logger.warn(`Audit event could not be recorded: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  list(options: { page?: number; limit?: number; category?: string; action?: string } = {}): AuditListResult {
    const page = Number.isFinite(options.page) ? Math.max(1, Math.floor(options.page as number)) : 1;
    const limit = Number.isFinite(options.limit) ? Math.min(200, Math.max(1, Math.floor(options.limit as number))) : 25;
    const category = typeof options.category === 'string' ? options.category.trim().slice(0, 80) : '';
    const action = typeof options.action === 'string' ? options.action.trim().slice(0, 120) : '';

    const clauses: string[] = [];
    const params: unknown[] = [];
    if (category) {
      clauses.push('category = ?');
      params.push(category);
    }
    if (action) {
      clauses.push('action = ?');
      params.push(action);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';

    const db = dbService.getRawDatabase();
    const totalRow = db.prepare(`SELECT COUNT(*) AS total FROM audit_events ${where}`).get(...params) as { total: number };
    const total = Number(totalRow.total);
    const rows = db.prepare(`
      SELECT id, timestamp, category, action, actor, target, outcome, detailsJson
      FROM audit_events
      ${where}
      ORDER BY timestamp DESC, id DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, (page - 1) * limit) as Array<Record<string, unknown>>;

    return {
      events: rows.map(row => {
        let details: Record<string, unknown> | null = null;
        if (row.detailsJson) {
          try {
            details = JSON.parse(String(row.detailsJson)) as Record<string, unknown>;
          } catch {
            details = { note: 'Unreadable audit details.' };
          }
        }
        return {
          id: Number(row.id),
          timestamp: String(row.timestamp),
          category: String(row.category),
          action: String(row.action),
          actor: String(row.actor),
          target: row.target ? String(row.target) : undefined,
          outcome: String(row.outcome) as AuditOutcome,
          details
        };
      }),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit))
    };
  }

  distinctCategories(): string[] {
    const rows = dbService.getRawDatabase().prepare('SELECT DISTINCT category FROM audit_events ORDER BY category ASC').all() as Array<{ category: string }>;
    return rows.map(row => row.category);
  }
}

export const auditService = new AuditService();
