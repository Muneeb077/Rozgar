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

/** Board slug as used in Greenhouse/Lever/Ashby URLs. */
export const BoardSlugSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'invalid board slug');

export const CompanySchema = z.object({
  id: IdSchema,
  name: ShortTextSchema,
  atsType: AtsTypeSchema,
  /** Null for companies without a public board (e.g. an Adzuna employer on Workday). */
  boardSlug: BoardSlugSchema.nullable(),
  discoveredVia: CompanyDiscoveryOriginSchema,
  lastPolledAt: IsoDateTimeSchema.nullable(),
});
export type Company = z.infer<typeof CompanySchema>;
