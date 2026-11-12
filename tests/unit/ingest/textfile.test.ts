import { describe, expect, it } from 'vitest';
import { IngestError, decodeTextFile, parseTextFileCandidates } from '../../../src/main/ingest';
import { ContentItemSchema } from '../../../src/shared/contracts/content';
import { fixture, fixtureBytes } from './helpers';

function rejects(fn: () => unknown): IngestError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(IngestError);
    return err as IngestError;
  }
  throw new Error('expected a throw');
}

const pick = (items: { id: string; text: string; parentId: string | null; section: string; fields: { title?: string } }[]) =>
  items.map((i) => ({ id: i.id, parent: i.parentId, section: i.section, title: i.fields.title ?? null, text: i.text }));

describe('parseTextFileCandidates', () => {
  it('splits Markdown by section headings, item headings and bullet lists', () => {
    const out = parseTextFileCandidates({ content: fixtureBytes('textfile/notes.md'), fileName: '/Users/someone/Documents/notes.md' });
    expect(out.source).toBe('textfile');
    for (const item of out.items) expect(ContentItemSchema.safeParse(item).success).toBe(true);
    expect(pick(out.items)).toEqual([
      { id: 'txt-notes-extra-notes-for-my-resume', parent: null, section: 'project', title: 'Extra notes for my resume', text: 'Things I did that are not on the resume yet.' },
      // B1-A05: a described project with no bullets gets its description as the rendered bullet.
      {
        id: 'txt-notes-extra-notes-for-my-resume.b1',
        parent: 'txt-notes-extra-notes-for-my-resume',
        section: 'project',
        title: null,
        text: 'Things I did that are not on the resume yet.',
      },
      {
        id: 'txt-notes-plant-watering-bot',
        parent: null,
        section: 'project',
        title: 'Plant Watering Bot',
        text: 'An Arduino and Python bot that waters plants based on soil moisture readings.',
      },
      { id: 'txt-notes-plant-watering-bot.b1', parent: 'txt-notes-plant-watering-bot', section: 'project', title: null, text: 'Reduced water use by 30% over a summer' },
      {
        id: 'txt-notes-plant-watering-bot.b2',
        parent: 'txt-notes-plant-watering-bot',
        section: 'project',
        title: null,
        text: 'Published the schematics as open hardware with a short build guide',
      },
      { id: 'txt-notes-chess-opening-trainer', parent: null, section: 'project', title: 'Chess Opening Trainer', text: '' },
      { id: 'txt-notes-chess-opening-trainer.b1', parent: 'txt-notes-chess-opening-trainer', section: 'project', title: null, text: 'Spaced-repetition drills for 200 openings' },
      { id: 'txt-notes-chess-opening-trainer.b2', parent: 'txt-notes-chess-opening-trainer', section: 'project', title: null, text: 'Built with TypeScript and IndexedDB' },
      {
        id: 'txt-notes-volunteer-tutor-city-library',
        parent: null,
        section: 'experience',
        title: 'Volunteer Tutor, City Library',
        text: 'Tutored high-school students in math every Saturday for two years.',
      },
      { id: 'txt-notes-p1', parent: null, section: 'skills', title: null, text: 'Docker' },
      { id: 'txt-notes-p2', parent: null, section: 'skills', title: null, text: 'PostgreSQL' },
      { id: 'txt-notes-p3', parent: null, section: 'skills', title: null, text: 'A loose paragraph at the end about hackathons, two of which I won.' },
    ]);
    // Only the base name is stored, with the line number.
    expect(out.items[2]!.source).toEqual({ kind: 'textfile', ref: 'notes.md:7' });
    expect(JSON.stringify(out.items)).not.toContain('rm -rf');
    expect(JSON.stringify(out.items)).not.toContain('someone');
  });

  it('recognizes plain-text headings (ALL CAPS, trailing colon)', () => {
    const out = parseTextFileCandidates({ content: fixture('textfile/plain.txt'), fileName: 'plain.txt' });
    expect(pick(out.items)).toEqual([
      { id: 'txt-plain-recipe-scaler', parent: null, section: 'project', title: 'Recipe Scaler', text: 'A small web app that scales recipe quantities and converts units.' },
      { id: 'txt-plain-recipe-scaler.b1', parent: 'txt-plain-recipe-scaler', section: 'project', title: null, text: 'Works offline' },
      { id: 'txt-plain-recipe-scaler.b2', parent: 'txt-plain-recipe-scaler', section: 'project', title: null, text: 'Supports metric and imperial units' },
      { id: 'txt-plain-p1', parent: null, section: 'award', title: null, text: "Dean's List, 2024 and 2025." },
    ]);
  });

  it('B1-A05: the summary bullet is one cleaned line of at most 300 chars; items with bullets get none', () => {
    const long = 'Word '.repeat(200);
    const out = parseTextFileCandidates({ content: `# Long Project\n${long}\n\nSecond para.\n\n# Listed\nIntro text.\n- own bullet\n`, fileName: 'a.md' });
    const bullet = out.items.find((i) => i.id === 'txt-a-long-project.b1')!;
    expect(bullet.parentId).toBe('txt-a-long-project');
    expect(bullet.text.length).toBeLessThanOrEqual(300);
    expect(bullet.text).not.toContain('\n');
    expect(out.items.filter((i) => i.parentId === 'txt-a-listed').map((i) => i.text)).toEqual(['own bullet']);
  });

  it('is deterministic (same input -> same ids)', () => {
    const a = parseTextFileCandidates({ content: fixture('textfile/notes.md'), fileName: 'notes.md' });
    const b = parseTextFileCandidates({ content: fixture('textfile/notes.md'), fileName: 'notes.md' });
    expect(b).toEqual(a);
  });

  it('caps size and item count, rejects other extensions', () => {
    expect(rejects(() => parseTextFileCandidates({ content: 'x'.repeat(1024 * 1024 + 1), fileName: 'a.txt' })).code).toBe('too_large');
    expect(rejects(() => parseTextFileCandidates({ content: new Uint8Array(1024 * 1024 + 1), fileName: 'a.txt' })).code).toBe('too_large');
    expect(rejects(() => parseTextFileCandidates({ content: 'hello', fileName: 'a.exe' })).code).toBe('unsupported');
    expect(rejects(() => parseTextFileCandidates({ content: 'hello', fileName: 'resume.tex' })).code).toBe('unsupported');
    const many = Array.from({ length: 50 }, (_, i) => `- bullet number ${i}`).join('\n');
    const out = parseTextFileCandidates({ content: many, fileName: 'a.txt', maxItems: 10 });
    expect(out.items).toHaveLength(10);
    expect(out.warnings[0]).toContain('only the first 10');
  });

  it('warns on an empty file', () => {
    expect(parseTextFileCandidates({ content: '\n\n  \n', fileName: 'a.md' }).warnings).toEqual(['The file has no text to import']);
  });
});

describe('decodeTextFile', () => {
  const sample = 'Café — résumé ✓\n';

  it('detects UTF-8 with and without BOM', () => {
    expect(decodeTextFile(Buffer.from(sample, 'utf8'))).toEqual({ text: sample, encoding: 'utf-8' });
    expect(decodeTextFile(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(sample)]))).toEqual({ text: sample, encoding: 'utf-8' });
  });

  it('detects UTF-16 LE/BE by BOM and without BOM', () => {
    const le = Buffer.from(sample, 'utf16le');
    const be = Buffer.from(le).swap16();
    expect(decodeTextFile(Buffer.concat([Buffer.from([0xff, 0xfe]), le]))).toEqual({ text: sample, encoding: 'utf-16le' });
    expect(decodeTextFile(Buffer.concat([Buffer.from([0xfe, 0xff]), be]))).toEqual({ text: sample, encoding: 'utf-16be' });
    const ascii = 'Projects\n- One\n- Two\n';
    expect(decodeTextFile(Buffer.from(ascii, 'utf16le'))).toEqual({ text: ascii, encoding: 'utf-16le' });
    expect(decodeTextFile(Buffer.from(ascii, 'utf16le').swap16())).toEqual({ text: ascii, encoding: 'utf-16be' });
  });

  it('falls back to Latin-1 for invalid UTF-8 and says so', () => {
    const bytes = Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x0a]); // "Café" in Latin-1
    expect(decodeTextFile(bytes)).toEqual({ text: 'Café\n', encoding: 'latin1' });
    const out = parseTextFileCandidates({ content: bytes, fileName: 'a.txt' });
    expect(out.items[0]!.text).toBe('Café');
    expect(out.warnings).toContain('The file is not valid UTF-8; it was read as Latin-1');
  });

  it('rejects binary files', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0xff, 0x00, 0x13]);
    expect(rejects(() => decodeTextFile(png)).code).toBe('unsupported');
    const controls = Buffer.from('\x01\x02\x03\x04\x05\x06'.repeat(100));
    expect(rejects(() => parseTextFileCandidates({ content: controls, fileName: 'a.txt' })).code).toBe('unsupported');
  });
});
