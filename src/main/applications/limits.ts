/**
 * Blast-radius limits for automation (SECURITY §4.6, SYSTEM_DESIGN R4): before Rozgar fills a form
 * or creates a Gmail draft,
 *
 * - **daily soft cap**: at most `settings.discovery.dailySoftCap` applications acted on (filled,
 *   drafted, or marked applied) since local midnight; and
 * - **company cooldown**: no other application at the same company (same company row or the same
 *   normalized employer name) acted on within `settings.discovery.companyCooldownDays`.
 *
 * The application itself never counts against either (re-filling the same form is allowed). "Soft":
 * the user can raise the cap or shorten the cooldown in Settings; Rozgar never bypasses it.
 */
import type { ActivityRow } from './repo';

export interface LimitSettings {
  dailySoftCap: number;
  companyCooldownDays: number;
}

export type LimitCheck = { ok: true } | { ok: false; reason: 'daily_cap' | 'cooldown'; message: string };

const DAY_MS = 86_400_000;

/** Local midnight of `now` (the user's day), as for discovery's queue cap. */
export function localDayStart(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/** The earliest time `checkLimits` needs activity from. */
export function activityWindowStart(now: Date, s: LimitSettings): Date {
  const day = localDayStart(now).getTime();
  const cool = now.getTime() - Math.max(0, s.companyCooldownDays) * DAY_MS;
  return new Date(Math.min(day, cool));
}

const latest = (r: ActivityRow): number => Math.max(r.filledAt ? Date.parse(r.filledAt) : -Infinity, r.appliedAt ? Date.parse(r.appliedAt) : -Infinity);

export function checkLimits(input: {
  applicationId: number;
  company: { companyId: number; nameKey: string } | null;
  activity: readonly ActivityRow[];
  settings: LimitSettings;
  now: Date;
}): LimitCheck {
  const { applicationId, company, settings, now } = input;
  const others = input.activity.filter((r) => r.applicationId !== applicationId);

  const dayStart = localDayStart(now).getTime();
  const today = new Set(others.filter((r) => latest(r) >= dayStart).map((r) => r.applicationId));
  if (today.size >= settings.dailySoftCap) {
    return {
      ok: false,
      reason: 'daily_cap',
      message: `You have reached today’s limit of ${settings.dailySoftCap} applications. Rozgar fills more tomorrow, or raise the daily limit in Settings.`,
    };
  }

  if (company && settings.companyCooldownDays > 0) {
    const since = now.getTime() - settings.companyCooldownDays * DAY_MS;
    const same = others.some((r) => (r.companyId === company.companyId || r.companyNameKey === company.nameKey) && latest(r) >= since);
    if (same) {
      return {
        ok: false,
        reason: 'cooldown',
        message: `You applied to this company in the last ${settings.companyCooldownDays} days. Rozgar waits before another application there; you can change the cooldown in Settings.`,
      };
    }
  }
  return { ok: true };
}
