import { z } from 'zod';

/**
 * Small building blocks shared by every contract file.
 * All timestamps crossing a boundary (IPC, DB rows mapped to contracts) are ISO-8601 UTC strings.
 */

/** ISO-8601 datetime string with offset, e.g. `2026-11-10T14:00:00.000Z`. */
export const IsoDateTimeSchema = z.iso.datetime({ offset: true });
export type IsoDateTime = z.infer<typeof IsoDateTimeSchema>;

/** Positive integer database id. */
export const IdSchema = z.number().int().positive();
export type Id = z.infer<typeof IdSchema>;

/** An absolute `https:` URL. Plain `http:` is rejected everywhere except the local Ollama endpoint. */
export const HttpsUrlSchema = z
  .url({ protocol: /^https$/ })
  .max(2048);
export type HttpsUrl = z.infer<typeof HttpsUrlSchema>;

/** Canadian provinces and territories (ISO 3166-2:CA suffixes). */
export const PROVINCES = [
  'AB',
  'BC',
  'MB',
  'NB',
  'NL',
  'NS',
  'NT',
  'NU',
  'ON',
  'PE',
  'QC',
  'SK',
  'YT',
] as const;
export const ProvinceSchema = z.enum(PROVINCES);
export type Province = z.infer<typeof ProvinceSchema>;

/** Bounded free text used for short labels (titles, names, cities). */
export const ShortTextSchema = z.string().trim().min(1).max(300);

/** Bounded free text used for long bodies (descriptions, letters). 200k chars is ample for any posting. */
export const LongTextSchema = z.string().max(200_000);
