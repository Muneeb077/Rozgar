import { z } from 'zod';
import { boardApiHost, type Job, type RawJob } from '../../shared/contracts';
import { assembleJob } from '../pipeline/normalize';
import {
  apiBoardCompanyName,
  ApiBoardPayloadSchema,
  apiBoardSource,
  idString,
  urlOnHost,
  type ApiBoardOptions,
  type ApiBoardSpec,
} from './board';
import { isRecord, type ReportingJobSource } from './core';

/**
 * Recruitee public careers-site API (no key): `GET {company}.recruitee.com/api/offers/` ->
 * `{ offers: [offer] }`, every offer with HTML `description` and `requirements` (one request per
 * board). The host is per company: it is built only by `boardApiHost('recruitee', slug)` and allowed
 * for the discovery run only. Prepare-only: never filled.
 */
const str = z.string().max(2_000_000).nullish();

export const RecruiteeOfferSchema = z.object({
  id: z.union([z.number(), z.string()]),
  slug: str,
  title: z.string().max(1000),
  status: str,
  description: str,
  requirements: str,
  location: str,
  city: str,
  state_name: str,
  state_code: str,
  country: str,
  country_code: str,
  remote: z.boolean().nullish(),
  hybrid: z.boolean().nullish(),
  on_site: z.boolean().nullish(),
  careers_url: str,
  careers_apply_url: str,
  department: str,
  company_name: str,
  published_at: str,
  created_at: str,
  locations: z
    .array(z.object({ city: str, state: str, country: str, country_code: str }))
    .max(100)
    .nullish(),
});

function offerId(p: unknown): string | null {
  if (!isRecord(p)) return null;
  // Draft / closed offers are not listed.
  if (typeof p.status === 'string' && p.status !== 'published') return null;
  return idString(p.id);
}

export const recruiteeSpec: ApiBoardSpec = {
  source: 'recruitee',
  resolve: (slug) => {
    const host = boardApiHost('recruitee', slug);
    return host === null ? null : { host, ref: null };
  },
  listRequest: (t) => ({ method: 'GET', url: `https://${t.host}/api/offers/` }),
  pageSize: null,
  parseList: (body) => (isRecord(body) && Array.isArray(body.offers) ? { postings: body.offers, total: null } : null),
  externalId: offerId,
  normalize: (raw) => normalizeRecruitee(raw),
  minIntervalMs: 1000,
  perCompanyHost: true,
};

export function createRecruiteeSource(options: ApiBoardOptions): ReportingJobSource {
  return apiBoardSource(recruiteeSpec, options);
}

const place = (...parts: Array<string | null | undefined>) =>
  parts.filter((x): x is string => typeof x === 'string' && x.trim() !== '').join(', ');

export function normalizeRecruitee(raw: RawJob): Job | null {
  if (raw.source !== 'recruitee') return null;
  const payload = ApiBoardPayloadSchema.safeParse(raw.payload);
  if (!payload.success) return null;
  const p = RecruiteeOfferSchema.safeParse(payload.data.posting);
  if (!p.success || (p.data.status != null && p.data.status !== 'published')) return null;
  const o = p.data;
  const board = payload.data.board;
  const offerSlug = typeof o.slug === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(o.slug) ? o.slug : null;
  // Links from the API must stay on the board's own host (B5-B01); otherwise build the offer page.
  const host = boardApiHost('recruitee', board.slug);
  const hosts = host === null ? [] : [host];
  const fallback = offerSlug === null || host === null ? null : `https://${host}/o/${offerSlug}`;
  const url = urlOnHost(o.careers_url, hosts) ?? fallback;
  const html = [o.description ?? '', o.requirements ? `<h3>Requirements</h3>${o.requirements}` : ''].filter((s) => s !== '').join('\n');
  return assembleJob({
    source: 'recruitee',
    externalId: raw.externalId,
    url,
    applyUrl: urlOnHost(o.careers_apply_url, hosts) ?? url,
    atsType: 'recruitee',
    companyName: apiBoardCompanyName({ ...board, apiCompanyName: board.apiCompanyName ?? o.company_name ?? null }),
    boardSlug: board.slug,
    title: o.title,
    locations: [o.location ?? place(o.city, o.state_name, o.country), ...(o.locations ?? []).map((l) => place(l.city, l.state, l.country))],
    locationHints: {
      country: o.country_code ?? o.country ?? null,
      workplace: o.remote === true ? 'remote' : o.hybrid === true ? 'hybrid' : o.on_site === true ? 'onsite' : null,
    },
    descriptionHtml: html === '' ? null : html,
    department: o.department ?? null,
    postedAt: o.published_at ?? o.created_at ?? null,
  });
}
