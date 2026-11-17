/**
 * Selector health: before anything is filled, every structural anchor of the ATS form must exist
 * exactly once and carry the expected label. If the ATS changed its markup, Rozgar reports what is
 * missing and fills nothing, instead of typing into the wrong fields.
 */
import type { Page } from 'playwright-core';
import type { AtsAdapter } from './adapters';
import type { ScannedField } from './scan';

export interface HealthReport {
  ok: boolean;
  problems: string[];
}

export async function checkFormHealth(page: Page, adapter: AtsAdapter, fields: readonly ScannedField[]): Promise<HealthReport> {
  const problems: string[] = [];
  for (const anchor of adapter.health) {
    const loc = page.locator(anchor.selector);
    const count = await loc.count();
    if (count !== 1) {
      problems.push(count === 0 ? `${anchor.name} not found` : `${anchor.name} is ambiguous (${count} matches)`);
      continue;
    }
    if (anchor.label) {
      const ref = await loc.getAttribute('data-rozgar-ref');
      const field = fields.find((f) => f.ref === ref);
      if (!field || !anchor.label.test(field.label)) problems.push(`${anchor.name} has an unexpected label`);
    }
  }
  return { ok: problems.length === 0, problems };
}
