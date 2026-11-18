/**
 * Lenient readers for untrusted ATS payloads: a field of the wrong type reads as absent, so one odd
 * value (a numeric option label, `required: "yes"`) never drops a question, and nothing from the
 * payload is used as an object prototype or code.
 */

/** Longest string read from a payload before normalisation (labels are capped again later). */
const MAX_STRING = 50_000;
const MAX_ITEMS = 1000;

export const asRecord = (v: unknown): Record<string, unknown> | null =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

export const asArray = (v: unknown, max = MAX_ITEMS): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);

/** A string (labels must be text), else null. */
export const asString = (v: unknown): string | null => (typeof v === 'string' ? v.slice(0, MAX_STRING) : null);

/** A string (or a finite number as text, e.g. an option label `7`), else null. */
export function asText(v: unknown): string | null {
  if (typeof v === 'string') return v.slice(0, MAX_STRING);
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

/** Own property only (never an inherited one such as `__proto__` / `constructor`). */
export function prop(o: Record<string, unknown> | null, key: string): unknown {
  return o !== null && Object.prototype.hasOwnProperty.call(o, key) ? o[key] : undefined;
}

/** The `key` text of each item of a list of option objects (`[{ label: 'Yes' }, …]`). */
export function optionTexts(v: unknown, key: string): string[] {
  return asArray(v).flatMap((o) => {
    const t = asText(prop(asRecord(o), key));
    return t === null ? [] : [t];
  });
}
