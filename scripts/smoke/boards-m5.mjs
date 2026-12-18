/**
 * Opt-in LIVE check of the M5-2 board adapters (SmartRecruiters, Workable, Recruitee, Workday).
 * Never run by tests or agents. Read-only: it only lists public job boards; it never applies.
 *
 *   ROZGAR_SMOKE_LIVE=1 npx tsx scripts/smoke/boards-m5.mjs \
 *     smartrecruiters:BantrelCo1 \
 *     workable:cntral \
 *     recruitee:acme \
 *     workday:https://altagas.wd3.myworkdayjobs.com/AltaGas
 *
 * One board per argument, `type:identifier`. SmartRecruiters takes the company identifier (case
 * kept), Workable / Recruitee the account subdomain, Workday the careers-site URL
 * (`https://{tenant}.wd{N}.myworkdayjobs.com/[{locale}/]{Site}`). At most 3 detail requests per
 * board, 1 s between requests to one host.
 *
 * Prints per board: requests, postings listed, complete listing or not, jobs returned, jobs that
 * normalize (Canada), errors, and the field names of the first list entry and detail, so the
 * adapters' field assumptions can be checked against the live APIs.
 * (Plain .mjs run through tsx, like the other smoke scripts.)
 */
import { createHttpClient } from '../../src/main/net/http';
import {
  createRecruiteeSource,
  createSmartRecruitersSource,
  createWorkableSource,
  createWorkdaySource,
  normalizeRawJob,
} from '../../src/main/sources';
import { boardApiHost, smartRecruitersBoard, workdayBoard } from '../../src/shared/contracts/company';

const FACTORIES = {
  smartrecruiters: createSmartRecruitersSource,
  workable: createWorkableSource,
  recruitee: createRecruiteeSource,
  workday: createWorkdaySource,
};

/** `type:identifier` -> `{ ats, slug, ref }`, validated by the same helpers the importer uses. */
function parseArg(arg) {
  const i = arg.indexOf(':');
  if (i < 0) throw new Error(`expected type:identifier, got ${arg}`);
  const ats = arg.slice(0, i).toLowerCase();
  const id = arg.slice(i + 1);
  if (!(ats in FACTORIES)) throw new Error(`unknown type ${ats} (smartrecruiters, workable, recruitee, workday)`);
  if (ats === 'smartrecruiters') {
    const b = smartRecruitersBoard(id);
    if (!b) throw new Error(`invalid SmartRecruiters identifier ${id}`);
    return { ats, slug: b.boardSlug, ref: b.boardRef };
  }
  if (ats === 'workday') {
    const u = new URL(id);
    const m = /^([a-z0-9][a-z0-9-]{0,62})\.wd(\d{1,3})\.myworkdayjobs\.com$/.exec(u.hostname.toLowerCase());
    const parts = u.pathname.split('/').filter((s) => s !== '');
    const site = parts.length > 1 && /^[a-z]{2}-[A-Z]{2}$/.test(parts[0]) ? parts[1] : parts[0];
    const b = m && site ? workdayBoard(m[1], Number(m[2]), site) : null;
    if (!b) throw new Error(`invalid Workday careers URL ${id}`);
    return { ats, slug: b.boardSlug, ref: b.boardRef };
  }
  const slug = id.toLowerCase();
  if (!boardApiHost(ats, slug)) throw new Error(`invalid ${ats} account ${id}`);
  return { ats, slug, ref: null };
}

const keys = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).sort().join(', ') : String(v));

async function main() {
  if (process.env.ROZGAR_SMOKE_LIVE !== '1') {
    console.error('Refusing to run: set ROZGAR_SMOKE_LIVE=1 to call the real job-board APIs.');
    process.exit(2);
  }
  const boards = process.argv.slice(2).map(parseArg);
  if (boards.length === 0) {
    console.error('Give at least one board, e.g. workable:cntral');
    process.exit(2);
  }
  const base = createHttpClient({ version: 'smoke' });
  // Per-company hosts only through boardApiHost, for this script's client only.
  const hosts = boards.flatMap((b) => (b.ats === 'recruitee' || b.ats === 'workday' ? [boardApiHost(b.ats, b.slug)] : []));
  const http = hosts.length > 0 ? base.withAllowedHosts(hosts) : base;
  const ctx = { http, signal: AbortSignal.timeout(10 * 60_000), now: () => new Date() };

  for (const b of boards) {
    const src = FACTORIES[b.ats]({ boards: [{ slug: b.slug, ref: b.ref, companyName: null }], maxDetailsPerBoard: 3, minIntervalMs: 1000 });
    const report = await src.fetchWithReport(ctx);
    const target = report.targets[0];
    const jobs = report.jobs.map((r) => normalizeRawJob(r)).filter((j) => j !== null);
    console.log(`\n== ${b.ats} ${b.slug}${b.ref ? ` (ref ${b.ref})` : ''}`);
    console.log(`requests ${report.requests}, outcome ${target?.outcome}, listed ${target?.postings ?? 0}, complete ${target?.complete}`);
    console.log(`jobs returned ${report.jobs.length}, normalized (Canada) ${jobs.length}`);
    for (const e of report.errors) console.log(`error: ${e.kind} ${e.status ?? ''} ${e.message}`);
    const first = report.jobs[0]?.payload;
    if (first) {
      console.log(`list entry fields: ${keys(first.posting)}`);
      if (first.detail !== undefined) {
        console.log(`detail fields: ${keys(first.detail)}`);
        if (b.ats === 'workday') console.log(`jobPostingInfo fields: ${keys(first.detail.jobPostingInfo)}`);
        if (b.ats === 'smartrecruiters') console.log(`jobAd.sections: ${keys(first.detail.jobAd?.sections)}`);
      }
    }
    for (const j of jobs.slice(0, 3)) {
      console.log(`- ${j.title} | ${j.location || '(no location)'} | ${j.province ?? '-'} ${j.remote} | ${j.lang} | ${j.description.length} chars | ${j.url}`);
    }
  }
}

main().catch((err) => {
  console.error('smoke failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
