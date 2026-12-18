/**
 * Settings screen (M3-4): pure helpers and label records. Contract enums are typed as
 * `Record<Enum, …>` so a value added to a contract fails the typecheck until it is labelled here
 * (the renderer imports contract *types* only, never zod values).
 */
import type {
  AiUsageRow,
  ClaudeModelId,
  DiscoverySourceId,
  LlmProviderId,
  LlmTask,
  SecretName,
  Settings,
} from '../../../../shared/contracts';

/**
 * Artifact retention bounds, mirrored from `contracts/settings.ts` (M4-1). A value import of that
 * module would pull zod into the renderer, whose object-schema set-up probes `new Function` and so
 * trips the CSP (`script-src eval`, M4-4). `tests/unit/m4-4/renderer-no-zod.test.ts` keeps them equal.
 */
export const MIN_ARTIFACT_RETENTION_DAYS = 7;
export const MAX_ARTIFACT_RETENTION_DAYS = 3650;
export const DEFAULT_ARTIFACT_RETENTION_DAYS = 90;

/**
 * Careers-page check bounds and the extra-keyword cap, mirrored from `contracts/settings.ts` (M5-4;
 * same reason as the retention bounds above; `tests/unit/renderer/m5-4` keeps them equal).
 */
export const MIN_PAGE_CHECK_INTERVAL_HOURS = 12;
export const MAX_PAGE_CHECK_INTERVAL_HOURS = 168;
export const DEFAULT_PAGE_CHECK_INTERVAL_HOURS = 24;
export const MAX_WATCH_EXTRA_KEYWORDS = 50;

export type SectionKey = 'sources' | 'watchlist' | 'ai' | 'keys' | 'tracker' | 'usage' | 'data';

export const SECTION_LABELS: Record<SectionKey, string> = {
  sources: 'Sources & filters',
  watchlist: 'Watchlist',
  ai: 'AI',
  keys: 'Keys & connections',
  tracker: 'Tracker',
  usage: 'AI usage',
  data: 'Your data',
};

export type DiscoverySettings = Settings['discovery'];
export type AiSettings = Settings['ai'];
export type WatchlistSettings = Settings['watchlist'];

/** Same as `MAX_SAVED_SEARCHES` in the settings contract (a unit test keeps them equal). */
export const MAX_SEARCHES = 20;

export const DISCOVERY_SOURCES: Record<DiscoverySourceId, { label: string; hint: string; needs?: readonly SecretName[] }> = {
  greenhouse: { label: 'Greenhouse', hint: 'Public job boards of Canadian employers that use Greenhouse.' },
  lever: { label: 'Lever', hint: 'Public job boards of employers that use Lever.' },
  ashby: { label: 'Ashby', hint: 'Public job boards of employers that use Ashby.' },
  adzuna: { label: 'Adzuna', hint: 'Job search across Canada with your saved searches.', needs: ['adzuna_app_id', 'adzuna_app_key'] },
  jooble: { label: 'Jooble', hint: 'Job search with your saved searches.', needs: ['jooble_api_key'] },
  // M5-2 (sources added by M5-0): boards of companies on your watchlist.
  smartrecruiters: { label: 'SmartRecruiters', hint: 'Public job boards of watchlist companies that use SmartRecruiters.' },
  workable: { label: 'Workable', hint: 'Public job boards of watchlist companies that use Workable.' },
  recruitee: { label: 'Recruitee', hint: 'Public job boards of watchlist companies that use Recruitee.' },
  workday: { label: 'Workday', hint: 'Job sites of watchlist companies that use Workday.' },
  jobbank: { label: 'Job Bank employers', hint: 'Finds employers on Job Bank Canada, then checks them for a public job board.' },
};

export const TASK_LABELS: Record<LlmTask, string> = {
  score: 'Match scoring',
  tailor: 'Resume tailoring',
  cover_letter: 'Cover letters',
  answer: 'Application answers',
};

export const PROVIDER_LABELS: Record<LlmProviderId, string> = {
  claude: 'Claude (cloud)',
  ollama: 'Ollama (this computer)',
  mock: 'Test provider (no AI)',
};

/** Providers that send text off the machine. Same as `REMOTE_LLM_PROVIDER_IDS` (unit test). */
export const REMOTE_PROVIDERS: readonly LlmProviderId[] = ['claude'];
export const isRemote = (p: LlmProviderId | undefined): boolean => p !== undefined && REMOTE_PROVIDERS.includes(p);

export const CLAUDE_MODEL_LABELS: Record<ClaudeModelId, string> = {
  'claude-haiku-5-5': 'Haiku 5.5 (fast, lowest cost)',
  'claude-sonnet-5-5': 'Sonnet 5.5',
  'claude-sonnet-5': 'Sonnet 5',
  'claude-opus-5-5': 'Opus 5.5 (highest cost)',
  'claude-opus-5': 'Opus 5',
};

/** The model main uses when none is chosen (`DEFAULT_CLAUDE_MODEL_BY_TASK`; unit test keeps them equal). */
export const DEFAULT_MODEL_BY_TASK: Record<LlmTask, ClaudeModelId> = {
  score: 'claude-haiku-5-5',
  tailor: 'claude-sonnet-5-5',
  cover_letter: 'claude-sonnet-5-5',
  answer: 'claude-sonnet-5-5',
};

export const TASKS = Object.keys(TASK_LABELS) as LlmTask[];

/**
 * Mirrors main's `patchEnablesCloudAi`: true when saving `next` over `current` lets resume and job
 * text leave the machine (local-only off, or a task moved to a cloud provider). Main decides; the UI
 * only uses this to explain the cloud terms and the OS prompt before saving.
 */
export function enablesCloudAi(current: AiSettings, next: AiSettings): boolean {
  if (!next.localOnly && current.localOnly) return true;
  return TASKS.some((t) => isRemote(next.providerByTask[t]) && !isRemote(current.providerByTask[t]));
}

/** True when the settings would send anything to a cloud AI. */
export function usesCloud(ai: AiSettings): boolean {
  return !ai.localOnly && TASKS.some((t) => isRemote(ai.providerByTask[t]));
}

/** Turning local-only on moves every cloud task to Ollama (main rejects the mix). */
export function withLocalOnly(ai: AiSettings, localOnly: boolean): AiSettings {
  if (!localOnly) return { ...ai, localOnly };
  const providerByTask = { ...ai.providerByTask };
  for (const t of TASKS) if (isRemote(providerByTask[t])) providerByTask[t] = 'ollama';
  return { ...ai, localOnly, providerByTask };
}

/** "a, b ,, c" → ["a", "b", "c"] (trimmed, empty and duplicate entries dropped). */
export function parseList(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(',')) {
    const v = part.trim();
    if (v !== '' && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  return out;
}

/** Stable equality for plain settings objects (key order independent). */
export function sameValue(a: unknown, b: unknown): boolean {
  return stable(a) === stable(b);
}

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    const entries = Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${stable(x)}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

// ---------------------------------------------------------------------------------------------
// Keys & connections
// ---------------------------------------------------------------------------------------------

export type KeyServiceId = 'anthropic' | 'adzuna' | 'jooble' | 'github' | 'gmail';

export const SECRET_LABELS: Record<SecretName, string> = {
  anthropic_api_key: 'Anthropic API key',
  adzuna_app_id: 'Adzuna App ID',
  adzuna_app_key: 'Adzuna App key',
  jooble_api_key: 'Jooble API key',
  github_token: 'GitHub token',
  gmail_client_id: 'Google OAuth client ID',
  gmail_client_secret: 'Google OAuth client secret',
};

export interface KeyService {
  id: KeyServiceId;
  title: string;
  what: string;
  secrets: readonly SecretName[];
  /** `secrets.test` checks it (Gmail is tested by connecting). */
  testable: boolean;
}

export const KEY_SERVICES: readonly KeyService[] = [
  { id: 'anthropic', title: 'Anthropic', what: 'Cloud AI (Claude) for scoring, tailoring, letters and answers.', secrets: ['anthropic_api_key'], testable: true },
  { id: 'adzuna', title: 'Adzuna', what: 'Job search with your saved searches. Needs both the App ID and the App key.', secrets: ['adzuna_app_id', 'adzuna_app_key'], testable: true },
  { id: 'jooble', title: 'Jooble', what: 'Job search with your saved searches.', secrets: ['jooble_api_key'], testable: true },
  { id: 'github', title: 'GitHub', what: 'Optional. Raises the limit when Rozgar imports your public repositories.', secrets: ['github_token'], testable: true },
];

export const GMAIL_SECRETS: readonly SecretName[] = ['gmail_client_id', 'gmail_client_secret'];

/** What the OS asks for when main re-authenticates (Touch ID / password, Windows Hello, or a dialog). */
export function reauthHint(platform: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): string {
  if (/Mac/i.test(platform)) return 'macOS will ask for Touch ID or your password.';
  if (/Win/i.test(platform)) return 'Windows will ask you to confirm it is you.';
  return 'Rozgar will ask you to confirm in a system dialog.';
}

/** Main's text when the OS check was cancelled or failed (`REAUTH_DENIED_MESSAGE`). */
export const REAUTH_DENIED = 'Rozgar could not confirm it is you. Nothing was changed.';

// ---------------------------------------------------------------------------------------------
// AI usage
// ---------------------------------------------------------------------------------------------

export type UsageRangeKey = '7' | '30' | '90';
export const USAGE_RANGES: Record<UsageRangeKey, string> = { '7': 'Last 7 days', '30': 'Last 30 days', '90': 'Last 90 days' };

const pad = (n: number) => String(n).padStart(2, '0');
/** Local calendar day `YYYY-MM-DD`. */
export function localDay(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Inclusive range of the last `days` local days, ending today. */
export function usageRange(days: number, now: Date = new Date()): { from: string; to: string } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));
  return { from: localDay(start), to: localDay(now) };
}

export interface UsageTotals {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheTokens: number;
  cost: number;
}

const empty = (): UsageTotals => ({ requests: 0, inputTokens: 0, outputTokens: 0, cacheTokens: 0, cost: 0 });

function add(t: UsageTotals, r: AiUsageRow): void {
  t.requests += r.requests;
  t.inputTokens += r.inputTokens;
  t.outputTokens += r.outputTokens;
  t.cacheTokens += r.cacheReadTokens + r.cacheWriteTokens;
  t.cost += r.estimatedCostUsd;
}

/** Totals grouped by `key`, in first-seen order (or sorted by `sort`). */
export function groupUsage<K extends string>(rows: readonly AiUsageRow[], key: (r: AiUsageRow) => K): { key: K; totals: UsageTotals }[] {
  const map = new Map<K, UsageTotals>();
  for (const r of rows) {
    const k = key(r);
    let t = map.get(k);
    if (!t) map.set(k, (t = empty()));
    add(t, r);
  }
  return [...map.entries()].map(([k, totals]) => ({ key: k, totals }));
}

export function totalUsage(rows: readonly AiUsageRow[]): UsageTotals {
  const t = empty();
  for (const r of rows) add(t, r);
  return t;
}

const USD = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const INT = new Intl.NumberFormat('en-CA');

/** "$0.42", "< $0.01" for tiny non-zero amounts, "$0.00". */
export function formatUsd(n: number): string {
  if (n > 0 && n < 0.005) return '< $0.01';
  return USD.format(n);
}

export function formatCount(n: number): string {
  return INT.format(n);
}
