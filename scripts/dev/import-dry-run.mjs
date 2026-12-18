/**
 * Watchlist import dry run (M5-1). Parses and classifies spreadsheets exactly like the in-app import
 * (zip guard, ExcelJS worker process, parse, classify, dedupe) with **no DB writes and no network**,
 * and prints the counts to stdout:
 *
 *   npx tsx scripts/dev/import-dry-run.mjs <file.xlsx|.csv|.tsv>...
 *
 * Prints, per file and for all files together: sheets read / skipped, rows by mode (before dedupe),
 * by ATS and by review reason, the planned (deduped) boards / pages / review / off, and up to 20
 * review samples per reason. Nothing is written anywhere: keep real data out of the repo (print only).
 */
import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { classifyCareersUrl } from '../../src/main/sources/board-slug';
import { createExcelHost } from '../../src/main/tracker/excel-host';
import { extractImportSheets, IMPORT_MAX_FILE_BYTES } from '../../src/main/watchlist/import';
import { parseSheets } from '../../src/main/watchlist/import/parse';
import { planImport, previewOf } from '../../src/main/watchlist/import/plan';

const SAMPLES = 20;
const emptyLookup = { board: () => null, page: () => null, employer: () => null };

const inc = (m, k, n = 1) => m.set(k, (m.get(k) ?? 0) + n);
const table = (title, m) => {
  console.log(`  ${title}`);
  for (const [k, v] of [...m].sort((a, b) => b[1] - a[1])) console.log(`    ${String(k).padEnd(28)} ${v}`);
};

function report(label, parsed) {
  const rows = parsed.rows;
  const byMode = new Map();
  const byAts = new Map();
  const byReason = new Map();
  const byHint = new Map();
  for (const r of rows) {
    const c = r.careers === null ? { mode: 'review', reason: 'no_link' } : classifyCareersUrl(r.careers, r.linkType);
    inc(byMode, c.mode);
    if (c.mode === 'board') inc(byAts, c.atsType);
    if (c.mode === 'review') inc(byReason, c.reason);
    if (r.off) inc(byMode, 'off (not verified sheet)');
    inc(byHint, r.linkType ?? '(none)');
  }
  const plan = planImport(rows);
  const p = previewOf(plan, emptyLookup);
  const oldTypes = ['greenhouse', 'lever', 'ashby'];
  const oldRows = oldTypes.reduce((n, a) => n + (byAts.get(a) ?? 0), 0);
  const newRows = [...byAts].filter(([a]) => !oldTypes.includes(a)).reduce((n, [, v]) => n + v, 0);

  console.log(`\n=== ${label} ===`);
  console.log(`  sheets read: ${parsed.sheetsRead.join(' | ')}`);
  console.log(`  sheets skipped: ${parsed.skipped.map((s) => `${s.sheet} (${s.reason})`).join(' | ') || '-'}`);
  console.log(`  data rows: ${rows.length}   rows without a name: ${parsed.nameless}   distinct links: ${plan.distinctLinks}`);
  table('rows by mode (before dedupe)', byMode);
  console.log(`  board rows before dedupe: old types ${oldRows}, new types ${newRows}`);
  table('board rows by ATS (before dedupe)', byAts);
  table('review rows by reason (before dedupe)', byReason);
  table('"Link Type" hint column (rows)', byHint);
  console.log('  planned (after dedupe):');
  const boards = Object.entries(p.counts.board).filter(([, v]) => v > 0);
  console.log(`    boards: ${plan.boards.length}  (${boards.map(([a, v]) => `${a} ${v}`).join(', ')})`);
  console.log(`    pages: ${p.counts.page}`);
  console.log(`    needs review: ${p.counts.needsReview}`);
  console.log(`    off (not verified, boards + pages): ${p.counts.off}`);
  console.log(`    review entries from not-verified rows: ${plan.review.filter((r) => r.off).length}`);
  console.log(`    duplicates folded: ${p.counts.duplicates}`);
  const reviewByReason = new Map();
  for (const r of plan.review) inc(reviewByReason, r.reason);
  table('review entries by reason (after dedupe)', reviewByReason);
  for (const reason of reviewByReason.keys()) {
    console.log(`  samples: ${reason}`);
    for (const r of plan.review.filter((x) => x.reason === reason).slice(0, SAMPLES)) {
      console.log(`    - ${r.name} [${r.province ?? '?'}] ${r.rawUrl ?? '(no link)'}`);
    }
  }
}

async function main() {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.error('usage: npx tsx scripts/dev/import-dry-run.mjs <file>...');
    process.exit(2);
  }
  const host = createExcelHost({ timeoutMs: 120_000 });
  const all = { sheetsRead: [], skipped: [], rows: [], nameless: 0 };
  try {
    for (const file of files) {
      if (statSync(file).size > IMPORT_MAX_FILE_BYTES) throw new Error(`${basename(file)} is larger than 25 MB`);
      const started = Date.now();
      const sheets = await extractImportSheets(basename(file), readFileSync(file), host);
      const parsed = parseSheets(sheets);
      console.log(`\n${basename(file)}: extracted in ${Date.now() - started} ms`);
      report(basename(file), parsed);
      all.sheetsRead.push(...parsed.sheetsRead.map((s) => `${basename(file)}:${s}`));
      all.skipped.push(...parsed.skipped.map((s) => ({ ...s, sheet: `${basename(file)}:${s.sheet}` })));
      for (const r of parsed.rows) all.rows.push({ ...r, index: all.rows.length });
      all.nameless += parsed.nameless;
    }
    if (files.length > 1) report('ALL FILES TOGETHER', all);
  } finally {
    await host.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? `${err.name}: ${err.message}` : err);
  process.exit(1);
});
