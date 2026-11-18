/**
 * Text-file ingestor (SYSTEM_DESIGN §2 "Ingestion"). The main process reads the `.txt` / `.md` file the
 * user picked in a native dialog and passes its bytes (or an already decoded string) here; this
 * module never touches the file system.
 *
 * - Size cap, encoding detection (UTF-8 / UTF-16 LE/BE BOMs, BOM-less UTF-16, Latin-1 fallback),
 *   binary files rejected.
 * - Split into items: a heading naming a resume section (`Experience`, `Projects`, ...) switches the
 *   section; any other heading starts an item; bullet lists become that item's bullets; loose
 *   paragraphs become items of their own.
 * - All text is untrusted data: cleaned and capped, never interpreted.
 */
import { ContentItemIdSchema, type ContentItem, type ContentSection } from '../../shared/contracts/content';
import { foldWords } from '../pipeline/text';
import { IngestError } from './errors';
import { markdownToText } from './markdown';
import type { IngestCandidates } from './merge';
import { cleanLine, cleanText, firstParagraph, MAX_REF, slug, summaryBullet, Warnings } from './sanitize';

export const MAX_TEXT_FILE_BYTES = 1024 * 1024;
export const TEXT_FILE_EXTENSIONS = ['txt', 'md', 'markdown'] as const;

export interface TextFileIngestOptions {
  /** File bytes as read from disk, or an already decoded string. */
  content: string | Uint8Array;
  /** The file's name (or path); only its base name is stored, in `source.ref`. */
  fileName: string;
  maxBytes?: number;
  /** Candidates returned at most. Default 300. */
  maxItems?: number;
}

export type TextEncodingName = 'utf-8' | 'utf-16le' | 'utf-16be' | 'latin1';

function swapBytes(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length - (bytes.length % 2));
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    out[i] = bytes[i + 1]!;
    out[i + 1] = bytes[i]!;
  }
  return out;
}

/** Decodes file bytes. Throws `IngestError('unsupported')` for binary data. */
export function decodeTextFile(bytes: Uint8Array): { text: string; encoding: TextEncodingName } {
  const b = bytes;
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) {
    return { text: decodeUtf8(b.subarray(3)), encoding: 'utf-8' };
  }
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(b.subarray(2)), encoding: 'utf-16le' };
  }
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
    return { text: new TextDecoder('utf-16le').decode(swapBytes(b.subarray(2))), encoding: 'utf-16be' };
  }
  // BOM-less UTF-16: ASCII-range text has a zero in every other byte.
  const sample = b.subarray(0, 4096);
  let evenZeros = 0;
  let oddZeros = 0;
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) {
      if (i % 2 === 0) evenZeros += 1;
      else oddZeros += 1;
    }
  }
  const half = sample.length / 2;
  if (half >= 2 && oddZeros > half * 0.4 && evenZeros < half * 0.05) {
    return { text: new TextDecoder('utf-16le').decode(b), encoding: 'utf-16le' };
  }
  if (half >= 2 && evenZeros > half * 0.4 && oddZeros < half * 0.05) {
    return { text: new TextDecoder('utf-16le').decode(swapBytes(b)), encoding: 'utf-16be' };
  }
  if (b.includes(0)) throw new IngestError('unsupported', 'The file is not a text file');
  try {
    return { text: decodeUtf8(b), encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('latin1').decode(b), encoding: 'latin1' };
  }
}

function decodeUtf8(b: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(b);
}

const SECTION_HEADINGS: ReadonlyArray<[RegExp, ContentSection]> = [
  [/^(work |professional |relevant )?(experience|employment( history)?|work history)$/, 'experience'],
  [/^((personal |side |selected |academic |key )?projects?|portfolio)$/, 'project'],
  [/^(education|academics?|academic background)$/, 'education'],
  [/^((technical )?skills|skills and tools|tech(nical)? stack|technologies|tools)$/, 'skills'],
  [/^(awards?|honou?rs( and awards)?|achievements|certifications?|awards and certifications)$/, 'award'],
  [/^(summary|profile|professional summary|about( me)?|objective)$/, 'summary'],
  [/^(contact( information| info)?)$/, 'contact'],
];

function sectionFor(heading: string): ContentSection | null {
  const f = foldWords(heading);
  for (const [re, section] of SECTION_HEADINGS) if (re.test(f)) return section;
  return null;
}

const ATX_MARKER_RE = /^\s{0,3}#{1,6}\s+/;

/**
 * Text of an ATX heading (`## Title ##`), or null when the line is not one. Linear (B1-A02): the
 * marker regex is anchored and bounded; the optional closing `#` run is stripped with plain scans.
 */
export function atxHeadingText(raw: string): string | null {
  const marker = ATX_MARKER_RE.exec(raw);
  if (!marker) return null;
  let text = raw.slice(marker[0].length).trimEnd();
  let k = text.length;
  while (k > 0 && text.charAt(k - 1) === '#') k--;
  // A closing run counts only after whitespace (`# C#` keeps its `#`).
  if (k < text.length && k > 0 && /\s/.test(text.charAt(k - 1))) text = text.slice(0, k).trimEnd();
  return text;
}

type Line =
  | { kind: 'heading'; text: string; line: number }
  | { kind: 'bullet'; text: string; line: number; indent: number }
  | { kind: 'text'; text: string; line: number; indent: number }
  | { kind: 'blank'; line: number };

const BULLET_RE = /^(\s*)(?:[-*+\u2022\u2023\u25e6\u2043\u2219\u25aa\u25cf\u2013]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;

function classify(lines: string[], markdown: boolean): Line[] {
  const out: Line[] = [];
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!.length > 5000 ? lines[i]!.slice(0, 5000) : lines[i]!;
    const n = i + 1;
    if (/^\s{0,3}(`{3,}|~{3,})/.test(raw)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    if (raw.trim() === '') {
      out.push({ kind: 'blank', line: n });
      continue;
    }
    // Horizontal rules.
    if (/^\s{0,3}([-*_=])(\s*\1){2,}\s*$/.test(raw)) {
      // Setext underline: the previous text line is a heading.
      const prev = out[out.length - 1];
      if (prev && prev.kind === 'text' && /^\s{0,3}[=-]+\s*$/.test(raw)) {
        out[out.length - 1] = { kind: 'heading', text: prev.text, line: prev.line };
      }
      continue;
    }
    const atx = atxHeadingText(raw);
    if (atx !== null) {
      out.push({ kind: 'heading', text: atx, line: n });
      continue;
    }
    const bullet = BULLET_RE.exec(raw);
    if (bullet) {
      out.push({ kind: 'bullet', text: bullet[2]!, line: n, indent: bullet[1]!.replace(/\t/g, '    ').length });
      continue;
    }
    const indent = /^\s*/.exec(raw)![0].replace(/\t/g, '    ').length;
    const t = raw.trim();
    // Plain-text headings: `Projects:` or a short ALL-CAPS line on its own.
    const prevBlank = out.length === 0 || out[out.length - 1]!.kind === 'blank' || out[out.length - 1]!.kind === 'heading';
    if (
      prevBlank &&
      t.length <= 80 &&
      ((/^[^.!?]{1,79}:$/.test(t) && !/https?:$/i.test(t)) ||
        (!markdown && /^[^a-z]{3,80}$/.test(t) && /[A-Z]{3}/.test(t)))
    ) {
      out.push({ kind: 'heading', text: t.replace(/:$/, ''), line: n });
      continue;
    }
    out.push({ kind: 'text', text: t, line: n, indent });
  }
  return out;
}

interface Draft {
  section: ContentSection;
  title: string | null;
  text: string[];
  line: number;
  parent: Draft | null;
  bullets: Draft[];
}

/** Splits a text/Markdown file into supplementary `textfile` candidates. */
export function parseTextFileCandidates(options: TextFileIngestOptions): IngestCandidates {
  const warnings = new Warnings();
  const maxBytes = options.maxBytes ?? MAX_TEXT_FILE_BYTES;
  const maxItems = Math.max(1, Math.min(options.maxItems ?? 300, 1000));
  const baseName = cleanLine(options.fileName.split(/[\\/]/).pop() ?? '', 200) || 'text-file';
  const ext = (/\.([A-Za-z0-9]+)$/.exec(baseName)?.[1] ?? '').toLowerCase();
  if (ext !== '' && !(TEXT_FILE_EXTENSIONS as readonly string[]).includes(ext)) {
    throw new IngestError('unsupported', 'Only .txt and .md files can be imported');
  }
  const markdown = ext === 'md' || ext === 'markdown';

  let text: string;
  if (typeof options.content === 'string') {
    if (options.content.length > maxBytes) throw new IngestError('too_large', 'The file is too large to import (max 1 MB)');
    text = options.content.replace(/^\ufeff/, '');
  } else {
    if (options.content.byteLength > maxBytes) throw new IngestError('too_large', 'The file is too large to import (max 1 MB)');
    const decoded = decodeTextFile(options.content);
    text = decoded.text.replace(/^\ufeff/, '');
    if (decoded.encoding === 'latin1') warnings.add('The file is not valid UTF-8; it was read as Latin-1');
  }
  // eslint-disable-next-line no-control-regex
  const controls = (text.slice(0, 8192).match(/[\u0000-\u0008\u000e-\u001f\u007f]/g) ?? []).length;
  if (controls > Math.max(8, Math.min(text.length, 8192) * 0.05)) throw new IngestError('unsupported', 'The file is not a text file');

  const lines = classify(text.replace(/\r\n?/g, '\n').split('\n'), markdown);
  const clean = (s: string) => (markdown ? markdownToText(s) : cleanText(s));

  const drafts: Draft[] = [];
  let section: ContentSection = 'project';
  let heading: Draft | null = null;
  let para: Draft | null = null;
  let lastBullet: Draft | null = null;
  let lastIndent = 0;
  let count = 0;
  for (const l of lines) {
    if (l.kind === 'blank') {
      para = null;
      continue;
    }
    if (l.kind === 'heading') {
      para = null;
      lastBullet = null;
      const s = sectionFor(clean(l.text));
      if (s !== null) {
        section = s;
        heading = null;
        continue;
      }
      heading = { section, title: l.text, text: [], line: l.line, parent: null, bullets: [] };
      drafts.push(heading);
      continue;
    }
    if (l.kind === 'bullet') {
      para = null;
      if (heading !== null) {
        lastBullet = { section, title: null, text: [l.text], line: l.line, parent: heading, bullets: [] };
        heading.bullets.push(lastBullet);
      } else {
        lastBullet = { section, title: null, text: [l.text], line: l.line, parent: null, bullets: [] };
        drafts.push(lastBullet);
      }
      lastIndent = l.indent;
      continue;
    }
    // Text: continuation of a bullet (indented), of a paragraph, or of the heading's description.
    if (lastBullet !== null && l.indent > lastIndent) {
      lastBullet.text.push(l.text);
      continue;
    }
    lastBullet = null;
    if (heading !== null && heading.bullets.length === 0) {
      heading.text.push(l.text);
      continue;
    }
    if (para === null) {
      para = { section, title: null, text: [], line: l.line, parent: null, bullets: [] };
      drafts.push(para);
    }
    para.text.push(l.text);
  }

  const fileSlug = slug(baseName.replace(/\.[A-Za-z0-9]+$/, ''), 30) || 'file';
  const used = new Set<string>();
  const items: ContentItem[] = [];
  const ref = (line: number) => `${baseName}:${line}`.slice(0, MAX_REF);
  let orderTop = 0;
  let paraN = 0;
  for (const d of drafts) {
    if (count >= maxItems) break;
    const title = d.title !== null ? cleanLine(markdown ? markdownToText(d.title, 600) : d.title, 300) : null;
    const body = clean(d.text.join('\n'));
    if (title === null && body === '') continue;
    if (title !== null && title === '' && body === '') continue;
    let stem = title ? `txt-${fileSlug}-${slug(title, 50) || 'item'}` : `txt-${fileSlug}-p${++paraN}`;
    if (!ContentItemIdSchema.safeParse(stem).success) stem = `txt-${fileSlug}-item`;
    let id = stem;
    for (let n = 2; used.has(id); n++) id = `${stem}-${n}`;
    used.add(id);
    items.push({
      id,
      parentId: null,
      section: d.section,
      text: body,
      fields: title ? { title } : {},
      source: { kind: 'textfile', ref: ref(d.line) },
      locked: false,
      pinned: false,
      order: orderTop++,
    });
    count += 1;
    let b = 0;
    if (d.section === 'project' && title && d.bullets.length === 0 && count < maxItems) {
      // A described project with no bullets of its own: its description becomes the rendered bullet.
      const summary = summaryBullet(items[items.length - 1]!, firstParagraph(body));
      if (summary !== null) {
        items.push(summary);
        b = 1;
        count += 1;
      }
    }
    for (const bullet of d.bullets) {
      if (count >= maxItems) break;
      const bt = clean(bullet.text.join(' '));
      if (bt === '') continue;
      items.push({
        id: `${id}.b${++b}`,
        parentId: id,
        section: d.section,
        text: bt,
        fields: {},
        source: { kind: 'textfile', ref: ref(bullet.line) },
        locked: false,
        pinned: false,
        order: b - 1,
      });
      count += 1;
    }
  }
  if (count >= maxItems) warnings.add(`The file has more than ${maxItems} items; only the first ${maxItems} were imported`);
  if (items.length === 0) warnings.add('The file has no text to import');
  return { source: 'textfile', items, warnings: warnings.list() };
}
