/**
 * M5 Fixer S — B5-B06: imported cell text. Decision: a NUL byte anywhere in a CSV / TSV refuses the
 * whole file (`wrong_type`), as a NUL in the first 64 KB already did. Names and other text cells lose
 * C0 / C1 controls, bidi controls and zero-width characters; normal whitespace is collapsed to one space.
 */
import { describe, expect, it } from 'vitest';
import { sniffImportFile } from '../../../src/main/watchlist/import';
import { cleanCellText, cleanCompanyName } from '../../../src/main/watchlist/import/parse';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('B5-B06: NUL bytes refuse a CSV / TSV', () => {
  const header = 'Company Name,Careers / Job Board Link\n';
  it('anywhere in the file: start, after 64 KB, last byte', () => {
    const pad = 'Filler Co,https://filler.example/careers\n'.repeat(2000);
    for (const body of [`\u0000${header}`, `${header}${pad}Nul\u0000Co,https://x.example\n`, `${header}${pad}\u0000`]) {
      for (const name of ['a.csv', 'a.tsv']) expect(() => sniffImportFile(name, bytes(body)), name).toThrow();
    }
  });
  it('a clean file still passes', () => {
    expect(sniffImportFile('a.csv', bytes(`${header}Acme,https://acme.example/careers\n`))).toBe('csv');
  });
});

describe('B5-B06: cell text cleaning', () => {
  it('removes controls, bidi and zero-width characters; collapses whitespace', () => {
    expect(cleanCompanyName('Acme\u0007\u001b[31m Corp')).toBe('Acme[31m Corp');
    expect(cleanCompanyName('Good‮liveE‬ Co')).toBe('GoodliveE Co');
    expect(cleanCompanyName('Zero​Width⁠﻿')).toBe('ZeroWidth');
    expect(cleanCompanyName(' ⁦Iso⁩ ‎Mark‏؜ Co\u0085\u009b ')).toBe('Iso Mark Co');
    expect(cleanCompanyName('Tab\tNew\r\nLine   Co')).toBe('Tab New Line Co');
    expect(cleanCompanyName('Soft­Hyphen')).toBe('SoftHyphen');
  });
  it('a name made only of invisible characters is empty (the row is skipped as nameless)', () => {
    expect(cleanCompanyName('‮​\u0007')).toBe('');
  });
  it('keeps real letters, accents and non-Latin scripts', () => {
    expect(cleanCellText('Café Montréal')).toBe('Café Montréal');
    expect(cleanCellText('شركة')).toBe('شركة');
  });
});
