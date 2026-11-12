/**
 * `llm_usage` persistence: the gateway's usage sink and the `ai.usage` report (SYSTEM_DESIGN §6).
 * Rows are stored with UTC timestamps and grouped by **local** calendar day for the report.
 */
import { and, gte, lt } from 'drizzle-orm';
import type { AiUsageRange, AiUsageReport, AiUsageRow } from '../../shared/contracts/llm';
import type { RozgarOrm } from '../db/client';
import { llmUsage } from '../db/schema';
import type { LlmUsageRecord } from './gateway';

export interface LlmUsageStore {
  record(row: LlmUsageRecord): void;
  report(range: AiUsageRange): AiUsageReport;
}

export interface LlmUsageStoreOptions {
  /** Local calendar day (`YYYY-MM-DD`) of a UTC instant. Default: the process time zone. */
  localDay?: (at: Date) => string;
}

const pad = (n: number) => String(n).padStart(2, '0');
export const processLocalDay = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function shiftDay(day: string, days: number): string {
  const t = Date.parse(`${day}T00:00:00Z`) + days * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

const MAX_ROWS = 10_000;

export function createLlmUsageStore(orm: RozgarOrm, options: LlmUsageStoreOptions = {}): LlmUsageStore {
  const localDay = options.localDay ?? processLocalDay;

  return {
    record(row) {
      orm.insert(llmUsage).values(row).run();
    },

    report(range) {
      // Any local day lies within one UTC day either side of the same date (offsets are < 24 h).
      const fromIso = `${shiftDay(range.from, -1)}T00:00:00.000Z`;
      const toIso = `${shiftDay(range.to, 2)}T00:00:00.000Z`;
      const rows = orm
        .select()
        .from(llmUsage)
        .where(and(gte(llmUsage.at, fromIso), lt(llmUsage.at, toIso)))
        .all();

      const groups = new Map<string, AiUsageRow>();
      for (const r of rows) {
        const at = new Date(r.at);
        if (Number.isNaN(at.getTime())) continue;
        const day = localDay(at);
        if (day < range.from || day > range.to) continue;
        const key = JSON.stringify([day, r.provider, r.model, r.task]);
        let g = groups.get(key);
        if (!g) {
          g = {
            day,
            provider: r.provider,
            model: r.model.slice(0, 100),
            task: r.task,
            requests: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            estimatedCostUsd: 0,
          };
          groups.set(key, g);
        }
        g.requests += 1;
        g.inputTokens += Math.max(0, r.inputTokens);
        g.outputTokens += Math.max(0, r.outputTokens);
        g.cacheReadTokens += Math.max(0, r.cacheReadTokens);
        g.cacheWriteTokens += Math.max(0, r.cacheWriteTokens);
        g.estimatedCostUsd += Math.max(0, r.estimatedCostUsd);
      }
      const out = [...groups.values()]
        .sort((a, b) => a.day.localeCompare(b.day) || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model) || a.task.localeCompare(b.task))
        .slice(0, MAX_ROWS)
        .map((g) => ({ ...g, estimatedCostUsd: Math.round(g.estimatedCostUsd * 1e6) / 1e6 }));
      const total = out.reduce((s, g) => s + g.estimatedCostUsd, 0);
      return { rows: out, totalEstimatedCostUsd: Math.round(total * 1e6) / 1e6 };
    },
  };
}
