/**
 * AI usage (`ai.usage`): tokens and estimated cost for a range of days, split by provider, task and
 * day. Costs are Rozgar's estimate from its built-in price table, in US dollars; local providers cost 0.
 */
import { useState } from 'react';
import type { AiUsageRow, LlmProviderId, LlmTask } from '../../../../shared/contracts';
import { call, EmptyState, ErrorState, formatDate, Select, Spinner, Table, useIpc, type Column } from '../../ui';
import {
  formatCount,
  formatUsd,
  groupUsage,
  isRemote,
  PROVIDER_LABELS,
  TASK_LABELS,
  totalUsage,
  usageRange,
  USAGE_RANGES,
  type UsageRangeKey,
  type UsageTotals,
} from './model';
import { Group } from './parts';

type Row<K> = { key: K; totals: UsageTotals };

function numberColumns<K>(): Column<Row<K>>[] {
  return [
    { key: 'requests', header: 'Requests', align: 'end', width: '90px', render: (r) => formatCount(r.totals.requests) },
    { key: 'in', header: 'Tokens in', align: 'end', width: '110px', render: (r) => formatCount(r.totals.inputTokens) },
    { key: 'out', header: 'Tokens out', align: 'end', width: '110px', render: (r) => formatCount(r.totals.outputTokens) },
    { key: 'cost', header: 'Estimated cost', align: 'end', width: '120px', render: (r) => formatUsd(r.totals.cost) },
  ];
}

export function UsagePanel() {
  const [range, setRange] = useState<UsageRangeKey>('30');
  const days = Number(range);
  const report = useIpc(() => call('ai.usage', usageRange(days)), [days]);
  const rows: readonly AiUsageRow[] = report.data?.rows ?? [];
  const total = totalUsage(rows);

  const byProvider = groupUsage(rows, (r) => r.provider);
  const byTask = groupUsage(rows, (r) => r.task);
  const byDay = groupUsage(rows, (r) => r.day).sort((a, b) => b.key.localeCompare(a.key));

  const providerCols: Column<Row<LlmProviderId>>[] = [
    {
      key: 'provider',
      header: 'Provider',
      render: (r) => (
        <span className="cell-role">
          <span>{PROVIDER_LABELS[r.key]}</span>
          <span className="cell-sub">{isRemote(r.key) ? 'Sent to the cloud' : 'Stayed on this computer'}</span>
        </span>
      ),
    },
    ...numberColumns<LlmProviderId>(),
  ];
  const taskCols: Column<Row<LlmTask>>[] = [{ key: 'task', header: 'Task', render: (r) => TASK_LABELS[r.key] }, ...numberColumns<LlmTask>()];
  const dayCols: Column<Row<string>>[] = [{ key: 'day', header: 'Day', render: (r) => formatDate(`${r.key}T12:00:00`) }, ...numberColumns<string>()];

  return (
    <div className="settings-stack">
      <Group
        title="AI usage"
        description="Tokens and Rozgar's cost estimate in US dollars. Your bill from Anthropic is the real figure; local AI costs nothing."
        actions={<Select label="Period" value={range} options={(Object.keys(USAGE_RANGES) as UsageRangeKey[]).map((value) => ({ value, label: USAGE_RANGES[value] }))} onChange={setRange} />}
      >
        {report.status === 'loading' ? (
          <div className="loading-block">
            <Spinner label="Loading AI usage" />
          </div>
        ) : report.status === 'error' && report.error ? (
          <ErrorState error={report.error} onRetry={report.reload} title="AI usage did not load" />
        ) : rows.length === 0 ? (
          <EmptyState title="No AI requests in this period." icon="info">
            <p>Usage appears here after Rozgar scores, tailors or writes something with AI.</p>
          </EmptyState>
        ) : (
          <div className="usage" data-testid="ai-usage">
            <dl className="usage-totals">
              <div>
                <dt>Estimated cost</dt>
                <dd data-testid="usage-cost">{formatUsd(report.data?.totalEstimatedCostUsd ?? total.cost)}</dd>
              </div>
              <div>
                <dt>Requests</dt>
                <dd>{formatCount(total.requests)}</dd>
              </div>
              <div>
                <dt>Tokens in</dt>
                <dd>{formatCount(total.inputTokens)}</dd>
              </div>
              <div>
                <dt>Tokens out</dt>
                <dd>{formatCount(total.outputTokens)}</dd>
              </div>
            </dl>
            <Table caption="AI usage by provider" showCaption columns={providerCols} rows={byProvider} rowKey={(r) => r.key} testId="usage-provider" className="table-mini" />
            <Table caption="AI usage by task" showCaption columns={taskCols} rows={byTask} rowKey={(r) => r.key} testId="usage-task" className="table-mini" />
            <Table caption="AI usage by day" showCaption columns={dayCols} rows={byDay} rowKey={(r) => r.key} testId="usage-day" className="table-mini" />
          </div>
        )}
      </Group>
    </div>
  );
}
