import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema, ShortTextSchema } from './common';

/** Applicant tracking system a company's postings live on. Only the first three are fillable. */
export const ATS_TYPES = ['greenhouse', 'lever', 'ashby', 'workday', 'other'] as const;
export const AtsTypeSchema = z.enum(ATS_TYPES);
export type AtsType = z.infer<typeof AtsTypeSchema>;

/** ATS types whose public boards Rozgar polls and whose forms it can pre-fill. */
export const FILLABLE_ATS_TYPES = ['greenhouse', 'lever', 'ashby'] as const satisfies readonly AtsType[];

/** How a company entered the registry (SYSTEM_DESIGN §2, company registry). */
export const COMPANY_DISCOVERY_ORIGINS = ['seed', 'adzuna', 'jooble', 'jobbank', 'manual'] as const;
export const CompanyDiscoveryOriginSchema = z.enum(COMPANY_DISCOVERY_ORIGINS);
export type CompanyDiscoveryOrigin = z.infer<typeof CompanyDiscoveryOriginSchema>;

/**
 * Board slug as used in Greenhouse/Lever/Ashby URLs. Slugs are case-insensitive on every supported ATS,
 * so they are normalized to lower case (B0-A06): `Stripe` and `stripe` are the same board.
 */
export const BoardSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9][a-z0-9._-]*$/, 'invalid board slug');

/**
 * Normalized company name used to deduplicate the registry (B0-A06), e.g. `Acme, Inc.` -> `acme inc`.
 * Unicode-normalized (NFKC), lower-cased, every run of characters that are not letters, combining marks
 * or digits collapsed to one space. Combining marks are kept (B0-RA05): Devanagari, Arabic, Hebrew or
 * Thai vowel signs distinguish names. Trimmed after truncation so the key is idempotent.
 */
export function companyNameKey(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, 300)
    .trim();
}

export const CompanyNameKeySchema = z
  .string()
  .min(1)
  .max(300)
  .refine((k) => companyNameKey(k) === k, { message: 'name key must be normalized with companyNameKey' });

export const CompanySchema = z.object({
  id: IdSchema,
  name: ShortTextSchema,
  /** `companyNameKey(name)`; unique among slug-less companies so they are not duplicated (B0-RA05). */
  nameKey: CompanyNameKeySchema,
  atsType: AtsTypeSchema,
  /** Null for companies without a public board (e.g. an Adzuna employer on Workday). */
  boardSlug: BoardSlugSchema.nullable(),
  discoveredVia: CompanyDiscoveryOriginSchema,
  lastPolledAt: IsoDateTimeSchema.nullable(),
  /**
   * Soft delete (B0-A07). Companies with job/application history are never hard-deleted; an archived
   * company is no longer polled and its postings are hidden from discovery.
   */
  archivedAt: IsoDateTimeSchema.nullable(),
});
export type Company = z.infer<typeof CompanySchema>;

/**
 * An employer/board found by a `CompanySource` (e.g. a Job Bank employer probed for a public
 * Greenhouse/Lever/Ashby board). Untrusted until validated with this schema.
 */
export const CompanyCandidateSchema = z.object({
  name: ShortTextSchema,
  atsType: AtsTypeSchema,
  boardSlug: BoardSlugSchema.nullable(),
});
export type CompanyCandidate = z.infer<typeof CompanyCandidateSchema>;
