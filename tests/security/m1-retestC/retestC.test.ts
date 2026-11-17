/**
 * M1 retest C (final, before hand-off): round-3 fixes by Fixer 5 (redaction, packaging) and
 * Fixer 6 (tracker re-pack). Open bugs are `it.fails` with their id (docs/loop/M1/bugs-retestC.md).
 */
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseRobots } from '../../../src/main/ingest/robots';
import { cleanText } from '../../../src/main/ingest/sanitize';
import { FORBIDDEN_PACKAGED_ENV, REVIEWED_HARMLESS_PACKAGED_ENV, firstForbiddenEnv } from '../../../src/main/launch-switches';
import { createLlmGateway } from '../../../src/main/llm/gateway';
import { MockProvider } from '../../../src/main/llm/mock';
import { createPiiRedactor } from '../../../src/main/llm/redact';
import { buildRedactionRules } from '../../../src/main/llm/redaction-rules';
import { newWorkbook } from '../../../src/main/tracker/workbook';
import { repackTracker } from '../../../src/main/tracker/zip-guard';
import { ProfileSchema } from '../../../src/shared/contracts/application';
import { defaultSettings } from '../../../src/shared/contracts/settings';
import { expectWithinBudget, expectWithinBudgetAsync } from '../../helpers/perf';
import { loadWorkbook, NOW, row, service, trackerFolder } from '../../unit/tracker/helpers';
import { entriesOf, rawZip, type RawEntry } from '../m1-retestA2/raw-zip';

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const SHEET = 'xl/worksheets/sheet1.xml';

async function baseEntries(): Promise<RawEntry[]> {
  return entriesOf(Buffer.from(await newWorkbook(NOW).xlsx.writeBuffer()));
}

async function load(data: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data as unknown as ExcelJS.Buffer);
  return wb;
}

const snapshot = (wb: ExcelJS.Workbook) =>
  wb.worksheets.map((ws) => {
    const rows: string[] = [];
    ws.eachRow((r, n) => rows.push(`${n}:${JSON.stringify(r.values)}`));
    return `${ws.name}|${rows.join('\n')}`;
  });

async function editParts(file: string, fn: (name: string, xml: string) => string): Promise<void> {
  const z = await JSZip.loadAsync(readFileSync(file));
  for (const name of Object.keys(z.files)) {
    if (z.files[name]!.dir || !/\.(xml|rels)$/.test(name)) continue;
    z.file(name, fn(name, await z.file(name)!.async('string')));
  }
  writeFileSync(file, await z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

// ---------------------------------------------------------------------------------------------
describe('B1-RC01: shared-string references the guard does not recognise as such', () => {
  /** One 250-run shared string referenced by 5,000 cells: 1.25 M runs, over the 1 M budget. */
  async function amplifier(cell: (r: number) => string): Promise<Buffer> {
    let body = '';
    for (let r = 1; r <= 5_000; r++) body += `<row r="${r}">${cell(r)}</row>`;
    const es = (await baseEntries()).filter((e) => e.name !== 'xl/sharedStrings.xml' && e.name !== SHEET);
    return rawZip([
      ...es,
      { name: 'xl/sharedStrings.xml', data: `<sst xmlns="${NS}"><si>${`<r><t>${'a'.repeat(120)}</t></r>`.repeat(250)}</si></sst>` },
      { name: SHEET, data: `<worksheet xmlns="${NS}"><sheetData>${body}</sheetData></worksheet>` },
    ]);
  }

  it('control: t="s" with <v>0</v> is charged and refused', async () => {
    expect(await repackTracker(await amplifier((r) => `<c r="A${r}" t="s"><v>0</v></c>`))).toMatchObject({ ok: false, reason: 'too_large' });
  });

  // ExcelJS reads the decoded attribute (`&#115;` = "s") and `parseInt(<v>)`. Fixed (M2-0a): the guard reads
  // both the same way, rewrites the cell canonically (`t="s"`, `<v>0</v>`) and charges that.
  it.each([
    ['t="&#115;"', (r: number) => `<c r="A${r}" t="&#115;"><v>0</v></c>`],
    ['<v>&#48;</v>', (r: number) => `<c r="A${r}" t="s"><v>&#48;</v></c>`],
    ['<v>00000000</v>', (r: number) => `<c r="A${r}" t="s"><v>00000000</v></c>`],
    ['<v>0.0</v>', (r: number) => `<c r="A${r}" t="s"><v>0.0</v></c>`],
  ])('B1-RC01 %s: same references, must be refused too', async (_n, cell) => {
    const zip = await amplifier(cell);
    const r = await repackTracker(zip);
    if (r.ok) {
      // What ExcelJS makes of the canonical buffer: every cell is the 250-run rich string.
      const v = (await load(r.data)).worksheets[0]!.getCell('A4000').value as { richText?: unknown[] };
      expect(v.richText?.length).toBe(250);
    }
    expect(r).toMatchObject({ ok: false, reason: 'too_large' });
  });
});

// ---------------------------------------------------------------------------------------------
describe('B1-RC02: <col> spans are not charged; ExcelJS materializes one Column per spanned column', () => {
  async function colBomb(sheets: number): Promise<Buffer> {
    const es = (await baseEntries()).filter((e) => !/^xl\/worksheets\/|^xl\/workbook\.xml$|^xl\/_rels\/workbook\.xml\.rels$/.test(e.name));
    let list = '';
    let rels = '';
    for (let i = 1; i <= sheets; i++) {
      list += `<sheet name="S${i}" sheetId="${i}" r:id="rId${i}"/>`;
      rels += `<Relationship Id="rId${i}" Type="${REL}/worksheet" Target="worksheets/sheet${i}.xml"/>`;
      es.push({ name: `xl/worksheets/sheet${i}.xml`, data: `<worksheet xmlns="${NS}"><cols><col min="1" max="16384" width="9"/></cols><sheetData/></worksheet>` });
    }
    es.push({ name: 'xl/workbook.xml', data: `<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${list}</sheets></workbook>` });
    es.push({ name: 'xl/_rels/workbook.xml.rels', data: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>` });
    return rawZip(es);
  }

  // ~110 KB on disk; 400 sheets × 16,384 Column objects ≈ 1.1 GB of ExcelJS heap (measured). Layer 2 (the
  // worker watchdog) still turns the 1,000-sheet version into `too_large`, so main survives. Fixed (M2-0a):
  // spans are charged against the per-workbook `maxSheetElements` budget.
  it('B1-RC02 400 sheets × <col min="1" max="16384"> must be refused by the guard', async () => {
    expect(await repackTracker(await colBomb(400))).toMatchObject({ ok: false, reason: 'too_large' });
  });

  it('layer 2 holds: the service reports too_large for 1,000 such sheets (main stays up)', async () => {
    const t = trackerFolder('rozgar-rc-');
    try {
      writeFileSync(t.file, await colBomb(1_000));
      const { svc } = service(t.dir);
      expect(await svc.readStatuses()).toMatchObject({ ok: false, reason: 'too_large' });
    } finally {
      t.cleanup();
    }
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------
describe('verified: re-pack rewriter on legal-but-unusual XML', () => {
  it('UTF-8 BOMs, entities and numeric character references load to the same model as the original', async () => {
    const t = trackerFolder('rozgar-rc-');
    try {
      const { svc } = service(t.dir);
      for (let i = 0; i < 3; i++) await svc.appendApplied(row({ company: `Co ${i} & "Sons" <x> é ✓` }));
      await editParts(t.file, (name, xml) => {
        const x = name === 'xl/sharedStrings.xml' ? xml.replace(/<t([^>]*)>Co 2/, '<t$1>&#x43;o 2') : xml;
        return `\ufeff${x}`;
      });
      const before = snapshot(await loadWorkbook(t.file));
      const r = await repackTracker(readFileSync(t.file));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(snapshot(await load(r.data))).toEqual(before);
      const a = await svc.appendApplied(row());
      expect(a.ok).toBe(true);
      const after = snapshot(await loadWorkbook(t.file))[0]!.split('\n');
      expect(after.slice(0, 4)).toEqual(before[0]!.split('\n').slice(0, 4));
    } finally {
      t.cleanup();
    }
  }, 60_000);

  it('a namespace-prefixed sheet (x:worksheet, OpenXML SDK style) is corrupt: backed up, never overwritten', async () => {
    const t = trackerFolder('rozgar-rc-');
    try {
      const { svc } = service(t.dir);
      await svc.appendApplied(row());
      await editParts(t.file, (name, xml) =>
        name === SHEET ? xml.replace(/<(\/?)([a-zA-Z]\w*)([ />])/g, (_m, s: string, n: string, e: string) => `<${s}x:${n}${e}`).replace('xmlns="', 'xmlns:x="') : xml,
      );
      const original = readFileSync(t.file);
      const a = await svc.appendApplied(row());
      expect(a).toMatchObject({ ok: false, reason: 'corrupt' });
      expect(readFileSync(t.file).equals(original)).toBe(true);
      expect(readdirSync(t.dir).some((f) => f.startsWith('Tracker.backup-'))).toBe(true);
    } finally {
      t.cleanup();
    }
  }, 60_000);

  it('a lossy save (a comment) backs the original up and warns content_dropped once', async () => {
    const t = trackerFolder('rozgar-rc-');
    try {
      const { svc } = service(t.dir);
      await svc.appendApplied(row());
      const wb = await loadWorkbook(t.file);
      wb.worksheets[0]!.getCell('A1').note = 'mine';
      writeFileSync(t.file, Buffer.from(await wb.xlsx.writeBuffer()));
      const original = readFileSync(t.file);
      const a = await svc.appendApplied(row());
      expect(a.ok).toBe(true);
      if (!a.ok) return;
      expect(a.warnings.map((w) => w.code)).toContain('content_dropped');
      const backup = readdirSync(t.dir).find((f) => f.startsWith('Tracker.backup-'));
      expect(backup).toBeDefined();
      expect(readFileSync(`${t.dir}/${backup!}`).equals(original)).toBe(true);
      const b = await svc.appendApplied(row());
      expect(b.ok && b.warnings.map((w) => w.code)).not.toContain('content_dropped');
    } finally {
      t.cleanup();
    }
  }, 60_000);

  it('rich text a user typed in another column survives an append', async () => {
    const t = trackerFolder('rozgar-rc-');
    try {
      const { svc } = service(t.dir);
      await svc.appendApplied(row());
      await svc.appendApplied(row());
      const wb = await loadWorkbook(t.file);
      const ws = wb.worksheets[0]!;
      ws.getCell('J2').value = { richText: [{ text: 'Called ', font: { bold: true } }, { text: 'recruiter' }] };
      ws.getCell('J3').value = { richText: [{ text: 'Second ', font: { italic: true } }, { text: 'note' }] };
      writeFileSync(t.file, Buffer.from(await wb.xlsx.writeBuffer()));
      expect((await svc.appendApplied(row())).ok).toBe(true);
      const after = (await loadWorkbook(t.file)).worksheets[0]!;
      expect(after.getCell('J2').text).toBe('Called recruiter');
      expect(after.getCell('J3').text).toBe('Second note');
    } finally {
      t.cleanup();
    }
  }, 60_000);

  it('perf: a 20,000-row Excel-styled tracker re-packs, reads and appends', async () => {
    const t = trackerFolder('rozgar-rc-');
    try {
      const { svc } = service(t.dir);
      await svc.appendApplied(row());
      const wb = await loadWorkbook(t.file);
      const ws = wb.worksheets[0]!;
      for (let i = 0; i < 20_000; i++) {
        ws.addRow([
          `RZ-${10_000 + i}`, new Date(Date.UTC(2026, 0, 1 + (i % 300))), `Company ${i}`, 'Developer',
          { text: 'posting', hyperlink: `https://jobs.example/${i}` }, `Line one\nLine two ${i} ${'lorem ipsum '.repeat(30)}`,
          ['Applied', 'Interview', 'Offer', 'Rejected'][i % 4],
        ]);
      }
      writeFileSync(t.file, Buffer.from(await wb.xlsx.writeBuffer()));
      const data = readFileSync(t.file);
      await expectWithinBudgetAsync(async () => expect((await repackTracker(data)).ok).toBe(true), 5_000, 'repack 20k rows');
      const t0 = performance.now();
      expect((await svc.readStatuses()).ok).toBe(true);
      const a = await svc.appendApplied(row());
      expect(a).toMatchObject({ ok: true, value: { appended: true, row: 20_003 } });
      // Measured ~1.8 s read + ~3.3 s append under load; the worker's own timeout is 30 s per request.
      expect(performance.now() - t0).toBeLessThan(25_000);
    } finally {
      t.cleanup();
    }
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------
const PROFILE = ProfileSchema.parse({
  contact: { firstName: 'Will', lastName: 'Tran', email: 'will.tran@example.com', phone: '+1 (416) 555-0199', city: 'Toronto', province: 'ON' },
  workAuthorization: 'permanent_resident',
  salary: { min: 95_000, max: 110_000, currency: 'CAD', period: 'year' },
  selfId: { gender: 'self_describe', genderSelfDescribe: 'genderfluid' },
});
const redactor = () => createPiiRedactor(buildRedactionRules(PROFILE));
const masked = (s: string) => redactor().redact(`Contact: ${s} end`).text;

describe('verified: buildRedactionRules passes the right Profile fields', () => {
  it('names, email, phone, work-auth phrase, self-described gender and salary; never city / province / enum words', () => {
    const r = buildRedactionRules(PROFILE);
    // B1-RC04: the work-auth phrase comes with its inflections (values match as whole words).
    expect(r.sensitiveValues).toEqual([
      'Will', 'Tran', 'Will Tran', 'will.tran@example.com', '+1 (416) 555-0199',
      'permanent resident', 'permanent residents', 'permanent residency', 'permanent residence', 'PR card', 'PR status', 'PR holder',
      'genderfluid',
    ]);
    expect(r.salary).toEqual({ min: 95_000, max: 110_000 });
    expect(JSON.stringify(r)).not.toMatch(/Toronto|"ON"|self_describe|permanent_resident/);
  });
});

describe('verified: the user\'s own values never reach the cloud transport (common spellings)', () => {
  it.each([
    '416.555.0199', '(416) 555 0199', '4165550199', '+14165550199', '1-416-555-0199', '416–555–0199', '416 555 01 99', '４１６５５５０１９９',
    '416 555 0199', '416​555​0199', 'tel:+14165550199', '001 416 555 0199', '555-0199', '416\n555\n0199', '416·555·0199', '٤١٦٥٥٥٠١٩٩',
    'WILL.TRAN@EXAMPLE.COM', 'will.tran＠example.com', 'will​.tran@example.com',
    '$95,000 – $110,000', '95K-110K', 'CAD 95,000', '95 000 $', '$95-110k', '95 to 110 thousand', 'ninety-five thousand', '95.000 €', 'CA$95K', 'C$95,000', '95,000.00 CAD', '$0.095M', 'a hundred and ten thousand',
    'Permanent Resident', 'permanent-resident', 'PERMANENT  RESIDENT', 'Genderfluid',
  ])('%s', (s) => {
    const out = masked(s);
    expect(out.replace(/\[REDACTED_[A-Z_]+\]/g, '')).not.toMatch(/416|555|0199|95|110|ninety|hundred|will|tran|example|permanent|resident|genderfluid/i);
    expect(redactor().leftovers(out)).toEqual([]);
  });

  it('end to end: the Claude provider receives none of them, and nothing is refused', async () => {
    const claude = new MockProvider(() => ({ ok: true }));
    const gw = createLlmGateway({
      getAiSettings: () => defaultSettings().ai,
      getSecretForUse: () => Promise.resolve('sk-ant-test-0000000000'),
      getRedactionRules: () => buildRedactionRules(PROFILE),
      providers: { claude },
    });
    const resume = 'Will Tran — Toronto, ON · 416.555.0199 · will.tran@example.com. Permanent Resident. Expecting $95K–$110K. Grew revenue $2M, 120k+ users.';
    const job = 'Senior dev (Job ID 4165551). Salary $120,000 - $140,000 CAD. Call 1-800-555-0100.';
    const res = await gw.complete({ task: 'tailor', system: 'Tailor the resume.', trusted: resume, untrusted: [job], schema: z.object({ ok: z.boolean() }), maxTokens: 2000 });
    expect(res).toBeDefined();
    const sent = JSON.stringify(claude.calls);
    expect(sent).not.toMatch(/0199|will\.tran|95K|110K|Permanent Resident/i);
    expect(sent).toMatch(/Toronto/);
    expect(sent).toMatch(/\$2M/);
    expect(sent).toMatch(/120k\+ users/);
    expect(sent).toMatch(/\$120,000 - \$140,000 CAD/);
    expect(sent).toMatch(/4165551/);
  });

  it('common first names never cause redaction_failed', () => {
    const text = 'Senior engineer at Acme Inc. Phone 416-555-0199, email a@b.com, salary $95k. AI, ML, Node.js. I am a Le Do An Ha Ho Yu Bo Ty Ma Li.';
    for (const n of ['Mark', 'Will', 'Grace', 'Anna', 'Jo', 'Al', 'Ed', 'Max', 'Sam', 'Lee', 'Kim', 'Ali', 'Muhammad', 'Priya', 'Chen', 'Ng', 'Wu', "O'Brien", 'Smith-Jones', 'José', 'Zoë', 'Nguyễn', 'Ma', 'Li', 'Le', 'Do', 'An', 'Ha', 'Ho', 'Yu', 'Ai', 'In', 'It', 'Is']) {
      const r = createPiiRedactor(buildRedactionRules(ProfileSchema.parse({ contact: { firstName: n, lastName: 'Xyzzy' }, salary: { min: 95_000, max: 110_000, currency: 'CAD', period: 'year' } })));
      expect(r.leftovers(r.redact(`${n} Xyzzy. ${text} Best, ${n}.`).text), n).toEqual([]);
    }
  });
});

describe('B1-RC03 (fixed): names match only as whole words, script-aware', () => {
  const nameRedactor = (first: string, last = 'Xyzzy') =>
    createPiiRedactor(buildRedactionRules(ProfileSchema.parse({ contact: { firstName: first, lastName: last } })));
  it.each([
    ['Tran', 'transfer, translate and transform data', 'transfer, translate and transform data'],
    ['Will', 'You will own the roadmap', 'You will own the roadmap'],
    ['Mark', 'Lead our marketing team', 'Lead our marketing team'],
    ['Chen', 'Fully stocked kitchen', 'Fully stocked kitchen'],
    ['King', 'Looking for a working student', 'Looking for a working student'],
    ['Hall', 'Town hall meetings, Hallmark cards and shallow copies', 'Town hall meetings, Hallmark cards and shallow copies'],
    ['Grace', 'A graceful exit; mark as done', 'A graceful exit; mark as done'],
    ['Park', 'Parking and parks', 'Parking and parks'],
    // Combining marks count as word characters: राम (Ram) is not masked inside रामायण.
    ['राम', 'रामायण पढ़ें', 'रामायण पढ़ें'],
    ['علي', 'عليها', 'عليها'],
  ])('B1-RC03 name %s is not masked inside other words', (name, input, expected) => {
    const r = nameRedactor(name);
    const out = r.redact(input).text;
    expect(out).toBe(expected);
    expect(r.leftovers(out)).toEqual([]);
  });
  it.each([
    ['Will', 'Will Xyzzy. Best, Will.', /will/i],
    ['Will', 'WILL leads; Will, please. Will you join?', /will/i],
    ['Will', 'github.com/will · @will · will_x', /will/i],
    ['Mark', 'Mark Xyzzy — MARK — markxyzzy', /mark/i],
    ['Tran', 'tran, Tran, TRAN, tran.', /tran/i],
    ['Chen', 'Chen; chen', /chen/i],
    ['राम', 'राम Xyzzy, राम।', /राम/],
  ])('B1-RC03 name %s itself is still masked: %s', (name, input, leak) => {
    const r = nameRedactor(name);
    const out = r.redact(input).text;
    expect(out).not.toMatch(leak);
    expect(out).not.toMatch(/xyzzy/i);
    expect(r.leftovers(out)).toEqual([]);
  });
  it('ambiguous first name: lower-case prose is kept, capitalized / full name / handle is masked, leftovers agree', () => {
    const r = redactor();
    const out = r.redact('Will Tran will lead. You will own it. Will. WillTran. linkedin.com/in/will').text;
    expect(out).toBe('[REDACTED_PERSONAL] will lead. You will own it. [REDACTED_PERSONAL]. [REDACTED_PERSONAL]. linkedin.com/in/[REDACTED_PERSONAL]');
    expect(r.leftovers(out)).toEqual([]);
    expect(r.leftovers('Will is here')).toEqual(['will']);
    expect(r.leftovers('you will')).toEqual([]);
  });
  it('control: the name itself (any case, glued full name) is still masked', () => {
    const out = redactor().redact('WILL TRAN, Will, tran, WillTran').text;
    expect(out).not.toMatch(/will|tran/i);
  });
  it('the work-auth phrase and self-described gender are whole words too', () => {
    const out = redactor().redact('Permanent residents may apply. Genderfluid; genderfluidity is a word.').text;
    expect(out).toBe('[REDACTED_PERSONAL] may apply. [REDACTED_PERSONAL]; genderfluidity is a word.');
  });
});

describe('B1-RC04 (fixed): rarer spellings of the user\'s own values are masked', () => {
  it.each([
    '416_555_0199', '416•555•0199', '416 • 555 • 0199', '416|555|0199', '416~555~0199', '416*555*0199', '416 | 555 | 0199',
    'permanent residency', 'Permanent Residence', 'PR card', 'PR status', '95kCAD', '95KUSD', '95/110k', '$95k/$110k',
    'one-hundred-ten-thousand', 'ninety-five-thousand', 'one-hundred-and-ten-thousand',
  ])(
    'B1-RC04 %s',
    (s) => {
      const out = masked(s);
      expect(out.replace(/\[REDACTED_[A-Z_]+\]/g, '')).not.toMatch(/416|555|0199|95|110|hundred|ninety|permanent|PR /i);
      expect(redactor().leftovers(out)).toEqual([]);
    },
  );
  it('the wider separators and hyphenated number words stay linear on hostile input', () => {
    const r = redactor();
    const hostile = [
      '4•'.repeat(40_000),
      '1 | '.repeat(30_000),
      'one-hundred-'.repeat(20_000),
      'ninety - '.repeat(20_000),
      'Will '.repeat(20_000) + 'will '.repeat(20_000),
      'a'.repeat(100_000),
    ];
    for (const h of hostile) expectWithinBudget(() => r.leftovers(r.redact(h).text), 1_500, h.slice(0, 12));
  });
  it.each(['PR reviews', 'public PR', '24/7 support', '95/100 score', '$120k/$140k', '5 • 4 • 3'])('B1-RC04 control: %s reaches the model', (s) => {
    expect(masked(s)).toBe(`Contact: ${s} end`);
  });
});

// ---------------------------------------------------------------------------------------------
describe('B1-RC05 (fixed): NODE_COMPILE_CACHE is refused by the packaged main process', () => {
  // Found on the fused, hardened `--mac dir` build: with NODE_COMPILE_CACHE=<dir> the app started and
  // wrote V8 code cache for app.asar/out/main/index.js there, re-used it on the next start (mtime unchanged)
  // and rewrote it when corrupted, i.e. main's bytecode was loaded from an env-chosen directory, outside
  // the asar integrity check. Same class as NODE_OPTIONS (fuse) and the B1-RB2-05 env list.
  it('B1-RC05 NODE_COMPILE_CACHE is on the refused packaged env list', () => {
    expect(FORBIDDEN_PACKAGED_ENV).toContain('NODE_COMPILE_CACHE');
    expect(firstForbiddenEnv({ NODE_COMPILE_CACHE: '/tmp/x' })).toBe('NODE_COMPILE_CACHE');
  });
  it('the other code-loading / debug hooks of Electron 45 are refused too', () => {
    for (const name of ['ELECTRON_LOG_ASAR_READS', 'ELECTRON_DISABLE_SANDBOX']) expect(firstForbiddenEnv({ [name]: '1' }), name).toBe(name);
  });
  it('variables reviewed as harmless are not refused (and never overlap the refused list)', () => {
    expect(REVIEWED_HARMLESS_PACKAGED_ENV).toContain('NODE_DISABLE_COMPILE_CACHE');
    for (const name of REVIEWED_HARMLESS_PACKAGED_ENV) {
      expect(firstForbiddenEnv({ [name]: '1' }), name).toBeUndefined();
      expect(FORBIDDEN_PACKAGED_ENV, name).not.toContain(name);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe('quick sanity (data-in round 3)', () => {
  it('ZWJ/ZWNJ kept inside joining scripts and emoji, stripped in Latin text', () => {
    expect(cleanText('می‌خواهم')).toBe('می‌خواهم');
    expect(cleanText('ශ්‍රී ලංකා')).toBe('ශ්‍රී ලංකා');
    expect(cleanText('👩‍💻 dev')).toBe('👩‍💻 dev');
    expect(cleanText('pay‍pal‌')).toBe('paypal');
  });
  it('an ordinary near-cap robots.txt serves a 1,000-link crawl without exhausting the budget', () => {
    let txt = 'User-agent: *\n';
    for (let i = 0; i < 1000; i++) txt += `Disallow: /private/section-${i}/sub/${'x'.repeat(i % 200)}\n`;
    const rules = parseRobots(txt);
    for (let i = 0; i < 1000; i++) rules.isAllowed(`/jobs/${i}?page=${i}`);
    expect(rules.exhausted()).toBe(false);
    expect(rules.isAllowed('/private/section-3/sub/xxx')).toBe(false);
  });
});

void existsSync;
