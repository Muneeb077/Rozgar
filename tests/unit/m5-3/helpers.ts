import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('../../fixtures/m5-3/', import.meta.url));

/** A synthetic careers-page fixture (`tests/fixtures/m5-3`). */
export function page(name: string): string {
  return readFileSync(DIR + name, 'utf8');
}

/** `relative-dates.html` with its placeholders filled in. */
export function datedPage(values: { a: string; b: string; c: string; date: string }): string {
  return page('relative-dates.html').replace('{{AGE_A}}', values.a).replace('{{AGE_B}}', values.b).replace('{{AGE_C}}', values.c).replace('{{DATE}}', values.date);
}
