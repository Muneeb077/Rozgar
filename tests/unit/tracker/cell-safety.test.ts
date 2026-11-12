/**
 * What may reach Tracker.xlsx (SECURITY §4.3): the column whitelist with canary PII, formula-injection
 * defence, Excel's cell-length limit, and XML-unsafe characters.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EXCEL_MAX_CELL_CHARS,
  TRUNCATION_MARKER,
  cellText,
  defuseFormula,
  safeHyperlink,
  stripXmlInvalid,
  truncateCell,
} from '../../../src/main/tracker/sanitize';
import { parseTrackerStatus } from '../../../src/main/tracker/columns';
import { loadWorkbook, row, service, sheetXml, trackerFolder, zipEntries } from './helpers';

let t: ReturnType<typeof trackerFolder>;
beforeEach(() => {
  t = trackerFolder();
});
afterEach(() => t.cleanup());

describe('column whitelist (PII canary)', () => {
  const CANARIES = {
    email: 'canary.person@example-pii.test',
    phone: '+1 709 555 0199',
    salary: 'CANARY_SALARY_123456',
    workAuthorization: 'CANARY_WORK_PERMIT',
    requiresSponsorship: 'CANARY_SPONSORSHIP',
    selfId: { gender: 'CANARY_GENDER', disability: 'CANARY_DISABILITY' },
    address: '12 Canary Street',
    notes: 'CANARY_NOTES',
  };

  it('writes only the seven tracker columns; extra fields on the input never reach the file', async () => {
    const { svc } = service(t.dir);
    const input = { ...row(), ...CANARIES, profile: { contact: { email: CANARIES.email } } };
    const r = await svc.appendApplied(input);
    expect(r).toMatchObject({ ok: true, value: { appended: true } });

    const entries = await zipEntries(t.file);
    const everything = Object.values(entries).join('\n');
    for (const needle of ['canary', 'CANARY', '555 0199', '5550199', 'Canary Street', 'example-pii']) {
      expect(everything, needle).not.toContain(needle);
    }
    const ws = (await loadWorkbook(t.file)).worksheets[0]!;
    expect(ws.columnCount).toBe(7);
    expect(ws.getRow(2).cellCount).toBe(7);
    // Workbook metadata carries no user name either.
    expect(entries['docProps/core.xml']).toMatch(/<dc:creator>Rozgar<\/dc:creator>/);
    expect(entries['docProps/core.xml']).not.toContain(process.env.USER ?? '\u0000none');
  });

  it('a hostile toString / getter on the input is never consulted', async () => {
    const { svc } = service(t.dir);
    const input = row();
    Object.defineProperty(input, 'email', {
      enumerable: true,
      get() {
        throw new Error('email getter must not be read');
      },
    });
    expect(await svc.appendApplied(input)).toMatchObject({ ok: true });
  });
});

describe('formula injection', () => {
  it('prefixes cells starting with = + - @ (and tab/CR, after leading spaces) with an apostrophe', async () => {
    const { svc } = service(t.dir);
    const payloads = ['=HYPERLINK("https://evil.test","x")', '+1+1', '-2+3', '@SUM(A1:A2)', '\t=1', '\r=1', '  =cmd|"/c calc"!A1'];
    for (const p of payloads) {
      await svc.appendApplied(row({ company: p, position: p, jobDescription: p, jobLink: p }));
    }
    const ws = (await loadWorkbook(t.file)).worksheets[0]!;
    payloads.forEach((p, i) => {
      // XML normalises a stored CR to LF on read; the apostrophe is what matters.
      for (const col of [2, 3, 4, 5]) expect(ws.getCell(i + 2, col).value).toBe(`'${p}`.replace('\r', '\n'));
    });
    const xml = await sheetXml(t.file);
    expect(xml).not.toMatch(/<f>|<f /);
  });

  it('defuseFormula covers CR and NBSP-indented formulas', () => {
    expect(defuseFormula('\r=1')).toBe("'\r=1");
    expect(defuseFormula('\u00A0=1')).toBe("'\u00A0=1");
  });

  it('leaves ordinary text alone', () => {
    for (const s of ['Acme', 'C++ Developer', 'Senior Dev - Backend', 'a=b', 'email@x', '']) {
      expect(defuseFormula(s)).toBe(s);
    }
  });
});

describe('long job descriptions', () => {
  it(`truncates text over Excel's ${EXCEL_MAX_CELL_CHARS}-character limit with a marker`, async () => {
    const { svc } = service(t.dir);
    const long = 'x'.repeat(50_000);
    const r = await svc.appendApplied(row({ jobDescription: long }));
    expect(r.ok && r.warnings.map((w) => w.code)).toEqual(['text_truncated']);
    const ws = (await loadWorkbook(t.file)).worksheets[0]!;
    const cell = ws.getCell('E2').value as string;
    expect(cell).toHaveLength(EXCEL_MAX_CELL_CHARS);
    expect(cell.endsWith(TRUNCATION_MARKER)).toBe(true);
    expect(cell.startsWith('xxxx')).toBe(true);
  });

  it('a description exactly at the limit is kept whole', async () => {
    const { svc } = service(t.dir);
    const exact = 'y'.repeat(EXCEL_MAX_CELL_CHARS);
    const r = await svc.appendApplied(row({ jobDescription: exact }));
    expect(r.ok && r.warnings).toEqual([]);
    const ws = (await loadWorkbook(t.file)).worksheets[0]!;
    expect(ws.getCell('E2').value).toBe(exact);
  });

  it('never splits a surrogate pair', () => {
    const emoji = '\u{1F680}';
    const s = 'a'.repeat(9) + emoji + 'b'.repeat(10);
    const { text, truncated } = truncateCell(s, 10 + 3, '...');
    expect(truncated).toBe(true);
    expect(text).toBe('a'.repeat(9) + '...');
    expect(truncateCell('short', 10, '...')).toEqual({ text: 'short', truncated: false });
  });
});

describe('XML safety', () => {
  it('strips control characters and lone surrogates that would corrupt the sheet', async () => {
    expect(stripXmlInvalid('a\u0000b\u0007c\u000Bd\uFFFEe\uD800f\uDC00g')).toBe('abcdefg');
    expect(stripXmlInvalid('tab\tnew\nline\r\u{1F680}')).toBe('tab\tnew\nline\r\u{1F680}');
    const { svc } = service(t.dir);
    const r = await svc.appendApplied(row({ jobDescription: 'bad\u0001chars\uD800here <script>&amp;' }));
    expect(r.ok).toBe(true);
    const ws = (await loadWorkbook(t.file)).worksheets[0]!;
    expect(ws.getCell('E2').value).toBe('badcharshere <script>&amp;');
  });

  it('only https URLs without credentials become hyperlinks', () => {
    expect(safeHyperlink('https://jobs.lever.co/a/1')).toBe('https://jobs.lever.co/a/1');
    for (const bad of ['http://x.test', 'javascript:alert(1)', 'file:///etc/passwd', 'https://u:p@x.test/', 'not a url', `https://x.test/${'a'.repeat(3000)}`]) {
      expect(safeHyperlink(bad), bad).toBeNull();
    }
  });
});

describe('reading cell values', () => {
  it('cellText handles every ExcelJS value shape', () => {
    expect(cellText(null)).toBe('');
    expect(cellText(undefined)).toBe('');
    expect(cellText('Interview')).toBe('Interview');
    expect(cellText(12)).toBe('12');
    expect(cellText(true)).toBe('true');
    expect(cellText(new Date('2026-01-02T00:00:00Z'))).toBe('2026-01-02T00:00:00.000Z');
    expect(cellText({ richText: [{ text: 'Re' }, { text: 'jected' }] })).toBe('Rejected');
    expect(cellText({ text: 'link', hyperlink: 'https://x.test' })).toBe('link');
    expect(cellText({ formula: 'A1', result: 'Offer' })).toBe('Offer');
    expect(cellText({ formula: 'A1' })).toBe('');
    expect(cellText({ error: '#N/A' })).toBe('');
  });

  it('parseTrackerStatus is case/space tolerant and rejects internal statuses', () => {
    expect(parseTrackerStatus(' interview ')).toBe('Interview');
    expect(parseTrackerStatus('NO RESPONSE')).toBe('No response');
    for (const s of ['queued', 'prepared', 'filled', 'Hired', '', 'Applied!']) expect(parseTrackerStatus(s)).toBeNull();
  });
});
