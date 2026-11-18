/**
 * `.tex` importer (SYSTEM_DESIGN §2 "Content pool", decision Q22(b)). Reads the user's master resume
 * once and returns:
 * - structured content items (contact, summary, education, experience → bullets, projects → bullets,
 *   skills groups, awards), each with a stable id and a `{ kind: 'tex', ref: '<file>:<line>' }` source;
 * - the layout as a template with named slots (template.ts), so tailored versions keep the user's
 *   exact look.
 *
 * Supported layout family: a single-column `article` resume with a title block (a `\Huge` name and one
 * contact row of `$|$`-separated entries with `\href` links), `\section*` headings, entries of the form
 * `\textbf{Title} \hfill \textbf{Dates}\\` + an organisation line + an `itemize` list (optionally wrapped
 * in `\begingroup`/`tabularx`/`\multicolumn`), project rows `\textbf{Name} & ... \\`, skills rows
 * `\textbf{Group:} a, b \\`, and `joblong`/`jobshort` environments.
 *
 * Anything else produces a warning and is either imported as plain text or kept verbatim in the
 * template, never dropped silently.
 */
import {
  ContentItemSchema,
  type ContentFields,
  type ContentItem,
  type ContentSection,
} from '../../shared/contracts/content';
import {
  type ContentSectionTemplate,
  type EntryTemplate,
  type ListTemplate,
  type ResumeTemplate,
  type TemplateSection,
  slot,
} from './template';
import {
  decodePlain,
  decodeTex,
  depthDelta,
  readGroup,
  skipSpaces,
  stripComment,
  type DecodeWarn,
} from './tex-decode';

export interface ImportOptions {
  /** Shown in `source.ref` (`<sourceName>:<line>`). Use a file name, not a full path. */
  sourceName?: string;
  /** Refuse larger sources (default 1 MB). */
  maxBytes?: number;
}

export interface TexImport {
  items: ContentItem[];
  template: ResumeTemplate;
  warnings: string[];
}

export class TexImportError extends Error {
  override readonly name = 'TexImportError';
}

const DEFAULT_MAX_BYTES = 1024 * 1024;
const MAX_WARNINGS = 200;

interface Line {
  /** 1-based line number in the source. */
  no: number;
  /** The line without comment text. */
  code: string;
}

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

const TRAILING_BREAK = /\s*\\\\\*?(\s*\[[^\]]*\])?\s*%?\s*$/;

function splitTrailingBreak(code: string): { body: string; tail: string } {
  const m = TRAILING_BREAK.exec(code);
  if (!m) {
    const pct = /\s*%\s*$/.exec(code);
    return pct ? { body: code.slice(0, pct.index), tail: code.slice(pct.index) } : { body: code, tail: '' };
  }
  return { body: code.slice(0, m.index), tail: code.slice(m.index) };
}

export function slugify(text: string, max = 40): string {
  const s = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const dash = cut.lastIndexOf('-');
  return (dash > 10 ? cut.slice(0, dash) : cut).replace(/-+$/, '');
}

const SECTION_PREFIX: Readonly<Record<ContentSection, string>> = {
  contact: 'contact',
  summary: 'summary',
  education: 'edu',
  experience: 'exp',
  project: 'proj',
  skills: 'skills',
  award: 'award',
};

/** Index of the first top-level occurrence of `needle` (outside braces) at or after `from`. */
function findTopLevel(s: string, needle: RegExp, from = 0): RegExpExecArray | null {
  let depth = 0;
  for (let i = from; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\') {
      if (depth === 0) {
        needle.lastIndex = i;
        const m = needle.exec(s);
        if (m && m.index === i) return m;
      }
      const w = /^\\([A-Za-z]+|.)/.exec(s.slice(i));
      i += (w ? w[0].length : 1) - 1;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    else if (depth === 0) {
      needle.lastIndex = i;
      const m = needle.exec(s);
      if (m && m.index === i) return m;
    }
  }
  return null;
}

/** True if the line carries no text: only layout commands, environment boundaries, braces and breaks. */
export function isLayoutOnly(code: string): boolean {
  let s = code;
  // Environment boundaries and their arguments (`\begin{tabularx}{\linewidth}{@{}l r@{}}`).
  for (;;) {
    const m = /\\(begin|end)\s*\{[^}]*\}/.exec(s);
    if (!m) break;
    let j = m.index + m[0].length;
    if (m[1] === 'begin') {
      for (;;) {
        const k = skipSpaces(s, j);
        const g = s[k] === '{' ? readGroup(s, k) : s[k] === '[' ? readGroup(s, k, '[', ']') : null;
        if (!g) break;
        j = g.end;
      }
    }
    s = s.slice(0, m.index) + ' ' + s.slice(j);
  }
  // `\multicolumn{n}{spec}{` / `\multirow{n}{w}{`: the column spec is layout; the content follows.
  for (;;) {
    const m = /\\(multicolumn|multirow|newcolumntype)\s*/.exec(s);
    if (!m) break;
    let j = m.index + m[0].length;
    for (let n = 0; n < 2; n++) {
      const k = skipSpaces(s, j);
      const g = readGroup(s, k);
      if (!g) break;
      j = g.end;
    }
    s = s.slice(0, m.index) + ' ' + s.slice(j);
  }
  const text = decodeTex(s).text;
  return !/[\p{L}\p{N}]/u.test(text);
}

function isListBegin(code: string): RegExpExecArray | null {
  return /^\s*\\begin\s*\{(itemize|enumerate)\}/.exec(code);
}
function isListEnd(code: string): boolean {
  return /^\s*\\end\s*\{(itemize|enumerate)\}/.test(code);
}

// ---------------------------------------------------------------------------------------------
// Builder state: items, ids and warnings
// ---------------------------------------------------------------------------------------------

class ImportState {
  readonly items: ContentItem[] = [];
  private readonly warningList: string[] = [];
  private readonly warningSet = new Set<string>();
  private readonly ids = new Set<string>();

  constructor(readonly sourceName: string) {}

  warn(message: string): void {
    if (this.warningSet.has(message)) return;
    this.warningSet.add(message);
    if (this.warningList.length < MAX_WARNINGS - 1) this.warningList.push(message);
    else if (this.warningList.length === MAX_WARNINGS - 1) this.warningList.push('more warnings were not shown');
  }

  warnAt(no: number): DecodeWarn {
    return (message) => this.warn(`line ${no}: ${message}`);
  }

  get warnings(): string[] {
    return [...this.warningList];
  }

  uniqueId(base: string): string {
    let id = base;
    for (let n = 2; this.ids.has(id); n++) id = `${base}-${n}`;
    this.ids.add(id);
    return id;
  }

  add(input: {
    id: string;
    parentId: string | null;
    section: ContentSection;
    text: string;
    fields?: ContentFields;
    line: number;
    order: number;
  }): ContentItem {
    const fields: ContentFields = {};
    for (const [key, value] of Object.entries(input.fields ?? {}) as [keyof ContentFields, string | undefined][]) {
      if (value === undefined || value === '') continue;
      const cap = key === 'url' ? 2048 : key === 'startDate' || key === 'endDate' ? 50 : 300;
      if (value.length > cap) this.warn(`line ${input.line}: ${key} was longer than ${cap} characters and was cut`);
      fields[key] = value.slice(0, cap);
    }
    let text = input.text;
    if (text.length > 5000) {
      this.warn(`line ${input.line}: text was longer than 5000 characters and was cut`);
      text = text.slice(0, 5000);
    }
    const item = ContentItemSchema.parse({
      id: input.id,
      parentId: input.parentId,
      section: input.section,
      text,
      fields,
      source: { kind: 'tex', ref: `${this.sourceName}:${input.line}` },
      locked: false,
      pinned: false,
      order: input.order,
    });
    this.items.push(item);
    return item;
  }
}

// ---------------------------------------------------------------------------------------------
// Header (name + contact row)
// ---------------------------------------------------------------------------------------------

const CONTACT_SEPARATOR =
  /(?:\s*\\ )?\s*(?:\$\s*\|\s*\$|\$\\(?:cdot|bullet|vert|mid|diamond)\$|\\textbar(?:\{\})?|\\textbullet(?:\{\})?|\|(?!\|)|\\quad)\s*(?:\\ )?\s*/y;

interface HeaderResult {
  header: string;
  contactSeparator: string;
}

function parseHeader(lines: Line[], st: ImportState): HeaderResult {
  const codes = lines.map((l) => l.code);
  let nameLine = -1;
  let contactLine = -1;

  // Name: the first \Huge / \huge / \LARGE / \Large text.
  for (let i = 0; i < codes.length && nameLine < 0; i++) {
    const code = codes[i]!;
    const m = /\\(Huge|huge|LARGE|Large)\b\s*/.exec(code);
    if (!m) continue;
    const at = m.index + m[0].length;
    let start: number;
    let end: number;
    if (code[at] === '{') {
      const g = readGroup(code, at);
      if (!g) continue;
      start = at + 1;
      end = g.end - 1;
    } else {
      // `{\Huge Name}` or `\Huge Name \\`.
      start = at;
      end = start;
      let depth = 0;
      while (end < code.length) {
        const ch = code[end];
        if (ch === '{') depth++;
        if (ch === '}') {
          if (depth === 0) break;
          depth--;
        }
        if (ch === '&' || code.startsWith('\\\\', end)) break;
        end++;
      }
    }
    const raw = code.slice(start, end);
    const name = decodePlain(raw, st.warnAt(lines[i]!.no));
    if (name === '') continue;
    codes[i] = code.slice(0, start) + slot('name') + code.slice(end);
    nameLine = i;
    st.add({
      id: st.uniqueId('contact'),
      parentId: null,
      section: 'contact',
      text: name,
      fields: { title: name },
      line: lines[i]!.no,
      order: 0,
    });
  }
  if (nameLine < 0) st.warn('header: no name found (expected \\Huge{Your Name}); the title block is kept as written');

  // Contact row: the line with the most separators / an email or mailto link.
  let best = 0;
  for (let i = 0; i < codes.length; i++) {
    if (i === nameLine) continue;
    const code = codes[i]!;
    let score = 0;
    if (/mailto:|[\w.+-]+@[\w-]+\.[\w.]+/.test(code)) score += 2;
    score += (code.match(/\$\s*\|\s*\$|\\textbar|\s\|\s|\$\\cdot\$|\$\\bullet\$/g) ?? []).length;
    if (score > best) {
      best = score;
      contactLine = i;
    }
  }

  let contactSeparator = ' \\ $|$ \\ ';
  if (contactLine < 0) {
    st.warn('header: no contact row found (email | phone | city | links); nothing was imported from it');
  } else {
    const code = codes[contactLine]!;
    const no = lines[contactLine]!.no;
    const lead = /^\s*/.exec(code)![0];
    const { body, tail } = splitTrailingBreak(code.slice(lead.length));
    // Split on top-level separators.
    const parts: string[] = [];
    let cur = 0;
    let firstSep: string | null = null;
    for (let i = 0; i < body.length; ) {
      const m = findTopLevel(body, CONTACT_SEPARATOR, i);
      if (!m) break;
      parts.push(body.slice(cur, m.index));
      firstSep ??= m[0];
      cur = m.index + m[0].length;
      i = cur;
    }
    parts.push(body.slice(cur));
    if (firstSep !== null) contactSeparator = firstSep;
    let order = 0;
    const parentId = st.items.find((x) => x.id === 'contact')?.id ?? null;
    if (parentId === null) {
      st.add({ id: st.uniqueId('contact'), parentId: null, section: 'contact', text: '', line: no, order: 0 });
    }
    for (const part of parts) {
      if (part.trim() === '') continue;
      const decoded = decodeTex(part, st.warnAt(no));
      const text = decoded.text.replaceAll('**', '').trim();
      if (text === '') {
        st.warn(`line ${no}: a contact entry has no text (icon only?) and was skipped`);
        continue;
      }
      const url = decoded.url;
      let kind: string;
      const fields: ContentFields = {};
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) || url?.startsWith('mailto:')) {
        kind = 'email';
        fields.url = url ?? `mailto:${text}`;
      } else if (!url && (text.match(/\d/g) ?? []).length >= 7 && /^[+\d\s().-]+$/.test(text)) {
        kind = 'phone';
      } else if (!url && /,\s*[A-Z]{2}$|,\s*(Canada|USA|United States)$/.test(text)) {
        kind = 'location';
        fields.location = text;
      } else {
        kind = slugify(text, 20) || 'link';
        if (url) fields.url = url;
        else st.warn(`line ${no}: contact entry "${text}" is not an email, phone, city or link; kept as text`);
      }
      st.add({
        id: st.uniqueId(`contact.${kind}`),
        parentId: 'contact',
        section: 'contact',
        text,
        fields,
        line: no,
        order: order++,
      });
    }
    codes[contactLine] = lead + slot('contact') + tail;
  }
  return { header: codes.map((c) => `${c}\n`).join(''), contactSeparator };
}

// ---------------------------------------------------------------------------------------------
// Block entries (education / experience / projects)
// ---------------------------------------------------------------------------------------------

type HeadingKind = 'A' | 'B' | 'C';

interface HeadingParse {
  kind: HeadingKind;
  titleRaw: string;
  datesRaw: string;
  /** The line with `title` and `dates` slots. */
  slotted: string;
}

function headingKind(code: string): HeadingKind | null {
  if (/^\s*\\begin\s*\{(joblong|jobshort)\}/.test(code)) return 'C';
  const m = /^\s*(?:\\noindent\s*)?\\textbf\s*(?=\{)/.exec(code);
  if (!m) return null;
  const g = readGroup(code, m[0].length);
  if (!g) return null;
  const rest = code.slice(g.end);
  if (/^\s*&/.test(rest)) return 'B';
  const label = decodePlain(g.content);
  if (label === '' || /:\s*$/.test(label) || /^\s*:/.test(rest)) return null;
  if (/\\hfill/.test(rest) || TRAILING_BREAK.test(rest)) return 'A';
  return null;
}

function parseHeading(code: string, kind: HeadingKind): HeadingParse {
  if (kind === 'C') {
    const m = /^\s*\\begin\s*\{(joblong|jobshort)\}\s*/.exec(code)!;
    const g1 = readGroup(code, m[0].length);
    const g2 = g1 ? readGroup(code, skipSpaces(code, g1.end)) : null;
    if (!g1 || !g2) return { kind, titleRaw: '', datesRaw: '', slotted: code };
    const g2start = skipSpaces(code, g1.end);
    return {
      kind,
      titleRaw: g1.content,
      datesRaw: g2.content,
      slotted:
        code.slice(0, m[0].length + 1) +
        slot('title') +
        code.slice(g1.end - 1, g2start + 1) +
        slot('dates') +
        code.slice(g2.end - 1),
    };
  }
  const m = /^\s*(?:\\noindent\s*)?\\textbf\s*/.exec(code)!;
  const g = readGroup(code, m[0].length)!;
  const head = code.slice(0, m[0].length + 1) + slot('title') + '}';
  const rest = code.slice(g.end);
  if (kind === 'B') {
    const amp = rest.indexOf('&');
    const afterAmp = rest.slice(amp + 1);
    const { body, tail } = splitTrailingBreak(afterAmp);
    const datesRaw = body.trim();
    return {
      kind,
      titleRaw: g.content,
      datesRaw,
      slotted: `${head}${rest.slice(0, amp + 1)} ${slot('dates')} ${tail.trimStart()}`,
    };
  }
  // Kind A.
  const { body, tail } = splitTrailingBreak(rest);
  const hf = /\\hfill\s*/.exec(body);
  if (!hf) {
    return { kind, titleRaw: g.content, datesRaw: '', slotted: head + body + ' \\hfill ' + slot('dates') + tail };
  }
  const afterFill = body.slice(hf.index + hf[0].length);
  const bold = /^\\textbf\s*(?=\{)/.exec(afterFill);
  if (bold) {
    const dg = readGroup(afterFill, bold[0].length);
    if (dg) {
      return {
        kind,
        titleRaw: g.content,
        datesRaw: dg.content,
        slotted:
          head +
          body.slice(0, hf.index + hf[0].length) +
          afterFill.slice(0, bold[0].length + 1) +
          slot('dates') +
          afterFill.slice(dg.end - 1) +
          tail,
      };
    }
  }
  return {
    kind,
    titleRaw: g.content,
    datesRaw: afterFill.trim(),
    slotted: head + body.slice(0, hf.index + hf[0].length) + slot('dates') + tail,
  };
}

const DATE_SPLIT = /\s*(?:---?|–|—|\\textendash(?:\{\})?|\\textemdash(?:\{\})?)\s*|\s+to\s+|\s+-\s+/;

function parseDates(raw: string, warn: DecodeWarn): { start: string; end: string; separator: string } {
  const sep = DATE_SPLIT.exec(raw);
  if (!sep) return { start: decodePlain(raw, warn), end: '', separator: ' -- ' };
  return {
    start: decodePlain(raw.slice(0, sep.index), warn),
    end: decodePlain(raw.slice(sep.index + sep[0].length), warn),
    separator: sep[0],
  };
}

const LOCATION_TAIL = /^(.*?),\s*((?:[^,]+,\s*(?:[A-Z]{2}|Canada|USA|United States))|Remote|Hybrid)$/;

function splitOrgLocation(text: string): { org: string; location: string } {
  const m = LOCATION_TAIL.exec(text);
  if (m && m[1]!.trim() !== '') return { org: m[1]!.trim(), location: m[2]!.trim() };
  return { org: text, location: '' };
}

interface ParsedList {
  template: ListTemplate;
  items: { text: string; line: number }[];
}

/** Parses `\begin{itemize}` … `\end{itemize}` at lines[from]; returns the list and the index after it. */
function parseList(lines: Line[], from: number, st: ImportState): { list: ParsedList; next: number } {
  const open = lines[from]!;
  let i = from + 1;
  const items: { text: string; line: number; raw: string[] }[] = [];
  let itemPrefix = '  \\item ';
  for (; i < lines.length; i++) {
    const code = lines[i]!.code;
    if (isListEnd(code)) break;
    const m = /^(\s*)\\item\b\s*(\[[^\]]*\]\s*)?/.exec(code);
    if (m) {
      if (items.length === 0) itemPrefix = `${m[1]!}\\item `;
      if (m[2]) st.warn(`line ${lines[i]!.no}: custom \\item label ${m[2].trim()} is not kept`);
      items.push({ text: '', line: lines[i]!.no, raw: [code.slice(m[0].length)] });
    } else if (code.trim() !== '') {
      if (items.length === 0) {
        st.warn(`line ${lines[i]!.no}: text before the first \\item was imported as a bullet`);
        items.push({ text: '', line: lines[i]!.no, raw: [code] });
      } else {
        items[items.length - 1]!.raw.push(code);
      }
    }
  }
  const close = i < lines.length ? lines[i]!.code : '\\end{itemize}';
  if (i >= lines.length) st.warn(`line ${open.no}: list is not closed`);
  return {
    list: {
      template: { open: `${open.code}\n`, itemPrefix, itemSuffix: '', close: `${close}\n` },
      items: items.map((it) => ({
        line: it.line,
        text: decodeTex(it.raw.join('\n'), st.warnAt(it.line)).text,
      })),
    },
    next: i + 1,
  };
}

interface EntryParse {
  template: EntryTemplate;
}

const AWARD_LABEL = /award|honou?r|achievement|scholarship|distinction|dean/i;

/**
 * Parses one block entry (its lines, heading at `headingAt`) into items and an entry template.
 */
function parseBlockEntry(
  lines: Line[],
  headingAt: number,
  section: ContentSection,
  order: number,
  st: ImportState,
  emitItems: boolean,
): EntryParse {
  const headLine = lines[headingAt]!;
  const kind = headingKind(headLine.code)!;
  const heading = parseHeading(headLine.code, kind);
  const w = st.warnAt(headLine.no);
  const titleDecoded = decodeTex(heading.titleRaw, w);
  const title = titleDecoded.text.replaceAll('**', '').trim();
  const dates = parseDates(heading.datesRaw, w);

  const body: string[] = [];
  let bullets: ListTemplate | null = null;
  let sublist: (ListTemplate & { kind: 'award' | 'detail' }) | null = null;
  let org = '';
  let location = '';
  let detail = '';
  let sawOrgLine = kind !== 'A';
  const bulletItems: { text: string; line: number; section: ContentSection }[] = [];
  const sublistItems: { text: string; line: number }[] = [];
  let strayAt = -1;

  for (let i = 0; i < headingAt; i++) body.push(`${lines[i]!.code}\n`);
  body.push(`${heading.slotted}\n`);

  // joblong / jobshort: the items sit directly in the environment.
  if (kind === 'C') {
    let i = headingAt + 1;
    const envItems: { text: string; line: number; raw: string[] }[] = [];
    let itemPrefix = '    \\item ';
    for (; i < lines.length; i++) {
      const code = lines[i]!.code;
      if (/^\s*\\end\s*\{(joblong|jobshort)\}/.test(code)) break;
      const m = /^(\s*)\\item\b\s*/.exec(code);
      if (m) {
        if (envItems.length === 0) itemPrefix = `${m[1]!}\\item `;
        envItems.push({ text: '', line: lines[i]!.no, raw: [code.slice(m[0].length)] });
      } else if (code.trim() !== '' && envItems.length > 0) {
        envItems[envItems.length - 1]!.raw.push(code);
      }
    }
    bullets = { open: '', itemPrefix, itemSuffix: '', close: '' };
    body.push(slot('bullets'));
    for (; i < lines.length; i++) body.push(`${lines[i]!.code}\n`);
    for (const it of envItems) {
      bulletItems.push({ text: decodeTex(it.raw.join('\n'), st.warnAt(it.line)).text, line: it.line, section });
    }
  } else {
    for (let i = headingAt + 1; i < lines.length; ) {
      const line = lines[i]!;
      const code = line.code;
      if (isListBegin(code)) {
        const { list, next } = parseList(lines, i, st);
        if (bullets === null) {
          bullets = list.template;
          body.push(slot('bullets'));
        } else {
          st.warn(`line ${line.no}: a second list in one entry was merged into the first`);
        }
        for (const it of list.items) bulletItems.push({ ...it, section });
        i = next;
        continue;
      }
      if (isLayoutOnly(code)) {
        body.push(`${code}\n`);
        i++;
        continue;
      }
      // A label line such as `\textbf{Honors \& Awards:}\\` starts a sub-list of plain lines.
      const label = /^(\s*)\\textbf\s*(?=\{)/.exec(code);
      if (label && sublist === null) {
        const g = readGroup(code, label[0].length);
        const after = g ? code.slice(g.end) : '';
        const labelText = g ? decodePlain(g.content) : '';
        if (g && /:$/.test(labelText) && TRAILING_BREAK.test(after) && after.replace(TRAILING_BREAK, '').trim() === '') {
          const subKind = AWARD_LABEL.test(labelText) ? 'award' : 'detail';
          let j = i + 1;
          let itemPrefix = '';
          let itemSuffix = '\\\\';
          for (; j < lines.length; j++) {
            const c = lines[j]!.code;
            if (isListBegin(c) || isLayoutOnly(c) || headingKind(c) !== null) break;
            const lead = /^\s*/.exec(c)![0];
            const { body: text, tail } = splitTrailingBreak(c.slice(lead.length));
            if (sublistItems.length === 0) {
              itemPrefix = lead;
              itemSuffix = tail.trim() === '' ? '' : tail.trimStart();
            }
            sublistItems.push({ text: decodeTex(text, st.warnAt(lines[j]!.no)).text, line: lines[j]!.no });
          }
          if (sublistItems.length > 0) {
            sublist = { kind: subKind, open: `${code}\n`, itemPrefix, itemSuffix, close: '' };
            body.push(slot('sublist'));
            if (subKind === 'detail') {
              st.warn(`line ${line.no}: sub-list "${labelText}" was imported as ${section} details`);
            }
            i = j;
            continue;
          }
        }
      }
      if (!sawOrgLine && bullets === null) {
        // The organisation line: `Org, City, PR \hfill Detail\\`.
        sawOrgLine = true;
        const lead = /^\s*/.exec(code)![0];
        const { body: content, tail } = splitTrailingBreak(code.slice(lead.length));
        const hf = findTopLevel(content, /\\hfill\b\s*/y);
        const left = hf ? content.slice(0, hf.index) : content;
        const right = hf ? content.slice(hf.index + hf[0].length) : '';
        const decodedLeft = decodePlain(left, st.warnAt(line.no));
        ({ org, location } = splitOrgLocation(decodedLeft));
        detail = decodeTex(right, st.warnAt(line.no)).text;
        body.push(`${lead}${slot('orgline')}${tail}\n`);
        i++;
        continue;
      }
      // Anything else with text: keep it as a bullet so nothing is lost.
      st.warn(`line ${line.no}: unrecognised line in "${title || section}" was imported as a bullet`);
      bulletItems.push({ text: decodeTex(code, st.warnAt(line.no)).text, line: line.no, section });
      if (bullets === null && strayAt < 0) {
        strayAt = body.length;
        body.push(slot('bullets'));
        bullets = { open: '\\begin{itemize}\n', itemPrefix: '  \\item ', itemSuffix: '', close: '\\end{itemize}\n' };
      }
      i++;
    }
  }

  if (emitItems) {
    const fields: ContentFields = { title, org, location, startDate: dates.start, endDate: dates.end };
    if (titleDecoded.url) fields.url = titleDecoded.url;
    const year = /\b(19|20)\d{2}\b/.exec(`${dates.start} ${dates.end}`)?.[0];
    const base = `${SECTION_PREFIX[section]}-${slugify(org || title) || 'item'}${year ? `-${year}` : ''}`;
    const id = st.uniqueId(base);
    st.add({ id, parentId: null, section, text: detail, fields, line: headLine.no, order });
    let n = 0;
    for (const b of bulletItems) {
      if (b.text === '') continue;
      st.add({ id: st.uniqueId(`${id}.b${++n}`), parentId: id, section: b.section, text: b.text, line: b.line, order: n - 1 });
    }
    let a = 0;
    for (const s of sublistItems) {
      if (s.text === '') continue;
      st.add({
        id: st.uniqueId(`${id}.a${++a}`),
        parentId: id,
        section: sublist?.kind === 'award' ? 'award' : section,
        text: s.text,
        line: s.line,
        order: a - 1,
      });
    }
  }

  return {
    template: {
      body: body.join(''),
      bullets,
      sublist,
      dateSeparator: dates.separator,
      labelFormat: null,
    },
  };
}

interface Region {
  start: number;
  /** First line of the heading (block) / row. */
  anchor: number;
  end: number;
}

/**
 * Splits a section body into entry regions by nesting depth. `anchors` are the heading lines.
 * Lines that only carry layout at container depth between entries become the leading "glue" of the
 * next entry; before the first entry they are the section prefix, after the last one the suffix.
 */
function regions(lines: Line[], anchors: number[]): { prefixEnd: number; regions: Region[]; suffixStart: number } {
  const dStart: number[] = [];
  const dEnd: number[] = [];
  let d = 0;
  for (const line of lines) {
    dStart.push(d);
    d += depthDelta(line.code);
    dEnd.push(d);
  }
  let c: number;
  if (anchors.length >= 2) {
    c = Infinity;
    for (let k = 1; k < anchors.length; k++) {
      for (let j = anchors[k - 1]!; j < anchors[k]!; j++) c = Math.min(c, dEnd[j]!);
    }
  } else {
    c = Infinity;
    for (let j = anchors[0]!; j < lines.length; j++) c = Math.min(c, dEnd[j]!);
  }
  c = Math.max(0, Math.min(c, dStart[anchors[0]!]!));

  const isGlue = (j: number): boolean => dStart[j] === c && dEnd[j] === c && isLayoutOnly(lines[j]!.code);
  const startOf = (anchor: number, floor: number): number => {
    let s = anchor;
    while (s - 1 >= floor && (dStart[s - 1]! > c || dEnd[s - 1]! > c)) s--;
    return s;
  };

  const out: Region[] = [];
  const starts = anchors.map((a, k) => startOf(a, k === 0 ? 0 : anchors[k - 1]! + 1));
  for (let k = 0; k < anchors.length; k++) {
    const limit = k + 1 < anchors.length ? starts[k + 1]! : lines.length;
    let end = limit;
    while (end - 1 > anchors[k]! && isGlue(end - 1)) end--;
    out.push({ start: starts[k]!, anchor: anchors[k]!, end });
  }
  // Glue between entries belongs to the next entry.
  for (let k = 1; k < out.length; k++) out[k]!.start = out[k - 1]!.end;
  return { prefixEnd: out[0]!.start, regions: out, suffixStart: out[out.length - 1]!.end };
}

const joinCode = (lines: Line[]): string => lines.map((l) => `${l.code}\n`).join('');

function parseBlockSection(
  lines: Line[],
  section: ContentSection,
  st: ImportState,
): Omit<ContentSectionTemplate, 'kind' | 'section' | 'heading' | 'headingRaw'> | null {
  const anchors: number[] = [];
  let inList = false;
  for (let i = 0; i < lines.length; i++) {
    const code = lines[i]!.code;
    if (isListBegin(code)) inList = true;
    if (!inList && headingKind(code) !== null) anchors.push(i);
    if (isListEnd(code)) inList = false;
  }
  if (anchors.length === 0) return null;
  const r = regions(lines, anchors);
  const templates: EntryTemplate[] = [];
  r.regions.forEach((reg, k) => {
    const slice = lines.slice(reg.start, reg.end);
    const parsed = parseBlockEntry(slice, reg.anchor - reg.start, section, k, st, true);
    if (k < 2) templates.push(parsed.template);
  });
  return {
    layout: 'block',
    prefix: joinCode(lines.slice(0, r.prefixEnd)),
    suffix: joinCode(lines.slice(r.suffixStart)),
    first: templates[0]!,
    next: templates[1] ?? templates[0]!,
  };
}

// ---------------------------------------------------------------------------------------------
// Rows (skills groups, award lines) and paragraphs (summary)
// ---------------------------------------------------------------------------------------------

interface RowParse {
  template: EntryTemplate;
  label: string;
  text: string;
}

function parseRow(code: string, no: number, section: ContentSection, st: ImportState): RowParse {
  const m = /^(\s*(?:\\item\b\s*)?)/.exec(code)!;
  const prefix = m[1]!;
  const { body, tail } = splitTrailingBreak(code.slice(prefix.length));
  const w = st.warnAt(no);
  if (section === 'skills') {
    const b = /^\\textbf\s*(?=\{)/.exec(body);
    if (b) {
      const g = readGroup(body, b[0].length);
      if (g) {
        let rest = body.slice(g.end);
        let labelRaw = g.content;
        let labelFormat = `\\textbf{${slot('title')}`;
        if (/:\s*$/.test(decodePlain(labelRaw))) {
          labelRaw = labelRaw.replace(/:\s*$/, '');
          labelFormat += ':}';
        } else if (/^\s*:/.test(rest)) {
          labelFormat += '}:';
          rest = rest.replace(/^\s*:/, '');
        } else {
          labelFormat += '}';
        }
        const gap = /^\s*/.exec(rest)![0];
        labelFormat += gap || ' ';
        return {
          template: {
            body: `${prefix}${slot('label')}${slot('text')}${tail}\n`,
            bullets: null,
            sublist: null,
            dateSeparator: ' -- ',
            labelFormat,
          },
          label: decodePlain(labelRaw, w),
          text: decodeTex(rest, w).text,
        };
      }
    }
    const colon = /^([^:{}\\]{1,60}):\s*/.exec(body);
    if (colon) {
      return {
        template: {
          body: `${prefix}${slot('label')}${slot('text')}${tail}\n`,
          bullets: null,
          sublist: null,
          dateSeparator: ' -- ',
          labelFormat: `${slot('title')}: `,
        },
        label: decodePlain(colon[1]!, w),
        text: decodeTex(body.slice(colon[0].length), w).text,
      };
    }
  }
  return {
    template: {
      body: `${prefix}${slot('text')}${tail}\n`,
      bullets: null,
      sublist: null,
      dateSeparator: ' -- ',
      labelFormat: null,
    },
    label: '',
    text: decodeTex(body, w).text,
  };
}

function parseRowSection(
  lines: Line[],
  section: ContentSection,
  st: ImportState,
): Omit<ContentSectionTemplate, 'kind' | 'section' | 'heading' | 'headingRaw'> | null {
  // Rows: lines with text; a line without a trailing `\\` continues onto the next text line.
  const rows: { first: number; last: number; code: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const code = lines[i]!.code;
    if (isLayoutOnly(code)) continue;
    const prev = rows[rows.length - 1];
    const continues =
      prev !== undefined &&
      prev.last === i - 1 &&
      !TRAILING_BREAK.test(prev.code) &&
      !/^\s*\\item\b/.test(code) &&
      !/^\s*\\textbf\b/.test(code);
    if (continues) {
      prev.last = i;
      prev.code += `\n${code}`;
    } else {
      rows.push({ first: i, last: i, code });
    }
  }
  if (rows.length === 0) return null;

  let groupOrder = 0;
  const parsed: RowParse[] = [];
  for (const row of rows) {
    const no = lines[row.first]!.no;
    const p = parseRow(row.code.replace(/\n\s*/g, ' '), no, section, st);
    parsed.push(p);
    if (p.text === '' && p.label === '') continue;
    if (section === 'skills') {
      if (p.label === '') st.warn(`line ${no}: skills row without a "Group:" label`);
      st.add({
        id: st.uniqueId(`skills-${slugify(p.label) || 'group'}`),
        parentId: null,
        section,
        text: p.text,
        fields: p.label ? { title: p.label } : {},
        line: no,
        order: groupOrder++,
      });
    } else {
      st.add({
        id: st.uniqueId(`${SECTION_PREFIX[section]}-${slugify(p.text) || 'item'}`),
        parentId: null,
        section,
        text: p.text,
        line: no,
        order: groupOrder++,
      });
    }
  }
  const firstIdx = Math.max(0, parsed.findIndex((p) => p.template.labelFormat !== null));
  const first = parsed[firstIdx]!.template;
  // Layout-only lines between the first two rows are the spacing between rows.
  const glue = rows.length >= 2 ? joinCode(lines.slice(rows[0]!.last + 1, rows[1]!.first)) : '';
  const lastRow = rows[rows.length - 1]!;
  for (let k = 1; k < rows.length; k++) {
    const between = lines.slice(rows[k - 1]!.last + 1, rows[k]!.first);
    if (joinCode(between) !== glue) st.warn(`line ${lines[rows[k]!.first]!.no}: uneven spacing between rows was normalised`);
  }
  return {
    layout: 'row',
    prefix: joinCode(lines.slice(0, rows[0]!.first)),
    suffix: joinCode(lines.slice(lastRow.last + 1)),
    first,
    next: { ...first, body: glue + first.body },
  };
}

function parseParagraphSection(
  lines: Line[],
  section: ContentSection,
  st: ImportState,
): Omit<ContentSectionTemplate, 'kind' | 'section' | 'heading' | 'headingRaw'> | null {
  const textLines = lines.map((l, i) => ({ l, i })).filter(({ l }) => !isLayoutOnly(l.code));
  if (textLines.length === 0) return null;
  const firstAt = textLines[0]!.i;
  const lastAt = textLines[textLines.length - 1]!.i;
  const text = decodeTex(
    lines
      .slice(firstAt, lastAt + 1)
      .map((l) => l.code)
      .join('\n'),
    st.warnAt(lines[firstAt]!.no),
  ).text;
  st.add({ id: st.uniqueId(SECTION_PREFIX[section]), parentId: null, section, text, line: lines[firstAt]!.no, order: 0 });
  const entry: EntryTemplate = { body: `${slot('text')}\n`, bullets: null, sublist: null, dateSeparator: ' -- ', labelFormat: null };
  return {
    layout: 'paragraph',
    prefix: joinCode(lines.slice(0, firstAt)),
    suffix: joinCode(lines.slice(lastAt + 1)),
    first: entry,
    next: entry,
  };
}

// ---------------------------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------------------------

function classifyHeading(heading: string): ContentSection | null {
  const h = heading.toLowerCase();
  if (/^(education|academic)/.test(h)) return 'education';
  if (/project/.test(h)) return 'project';
  if (/skill|technolog|competenc|tools/.test(h)) return 'skills';
  if (/experience|employment|work history|career/.test(h)) return 'experience';
  if (/summary|profile|objective|about me/.test(h)) return 'summary';
  if (/award|honou?r|achievement|scholarship/.test(h)) return 'award';
  return null;
}

const SECTION_LINE = /^\s*\\section\*?\s*(?=\{)/;

/**
 * Parses a master resume. Throws `TexImportError` if the source is too large or not a LaTeX document.
 */
export function importTex(source: string, options: ImportOptions = {}): TexImport {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  if (Buffer.byteLength(source, 'utf8') > maxBytes) {
    throw new TexImportError(`the .tex file is larger than ${Math.round(maxBytes / 1024)} KB`);
  }
  const st = new ImportState(options.sourceName ?? 'master.tex');

  let text = source.replace(/\r\n?/g, '\n');
  // Control characters (other than tab/newline) have no place in a .tex file; they also keep slot
  // markers unforgeable.
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) {
    st.warn('control characters in the file were removed');
    // eslint-disable-next-line no-control-regex -- see above
    text = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
  }
  const rawLines = text.split('\n');
  const codeOf = (s: string): string => stripComment(s);

  const begin = rawLines.findIndex((l) => /\\begin\s*\{document\}/.test(codeOf(l)));
  if (begin < 0) throw new TexImportError('no \\begin{document} found: this does not look like a LaTeX resume');
  let end = rawLines.findIndex((l, i) => i > begin && /\\end\s*\{document\}/.test(codeOf(l)));
  if (end < 0) {
    st.warn('no \\end{document} found; one was added');
    end = rawLines.length;
  }

  const beginLine = rawLines[begin]!;
  const beginAt = /\\begin\s*\{document\}/.exec(beginLine)!;
  const afterBegin = beginLine.slice(beginAt.index + beginAt[0].length);
  const preamble = [...rawLines.slice(0, begin), beginLine.slice(0, beginAt.index + beginAt[0].length)].join('\n') + '\n';

  const body: Line[] = [];
  const pushLine = (raw: string, no: number): void => {
    const code = stripComment(raw);
    if (raw.trim().startsWith('%')) return;
    body.push({ no, code: code.trimEnd() });
  };
  if (afterBegin.trim() !== '') pushLine(afterBegin, begin + 1);
  for (let i = begin + 1; i < end; i++) pushLine(rawLines[i]!, i + 1);
  if (end < rawLines.length) {
    const endLine = rawLines[end]!;
    const at = /\\end\s*\{document\}/.exec(endLine)!;
    if (endLine.slice(0, at.index).trim() !== '') pushLine(endLine.slice(0, at.index), end + 1);
  }

  const sectionStarts = body.map((l, i) => (SECTION_LINE.test(l.code) ? i : -1)).filter((i) => i >= 0);
  const headerLines = body.slice(0, sectionStarts[0] ?? body.length);
  const { header, contactSeparator } = parseHeader(headerLines, st);
  if (sectionStarts.length === 0) st.warn('no \\section headings found; only the title block was imported');

  const sections: TemplateSection[] = [];
  const used = new Set<ContentSection>();
  sectionStarts.forEach((startIdx, k) => {
    const headLine = body[startIdx]!;
    const m = SECTION_LINE.exec(headLine.code)!;
    const g = readGroup(headLine.code, m[0].length);
    const heading = g ? decodePlain(g.content, st.warnAt(headLine.no)) : '';
    const sectionLines = body.slice(startIdx + 1, sectionStarts[k + 1] ?? body.length);
    const rawSection = joinCode([headLine, ...sectionLines]);
    let kind = classifyHeading(heading);
    if (kind !== null && used.has(kind)) {
      st.warn(`line ${headLine.no}: a second ${kind} section "${heading}" is kept as written (not imported)`);
      kind = null;
    }
    if (kind === null) {
      if (classifyHeading(heading) === null) {
        st.warn(`line ${headLine.no}: section "${heading}" is not a known resume section; it is kept as written and not imported as content`);
      }
      sections.push({ kind: 'static', heading, raw: rawSection });
      return;
    }
    const before = st.items.length;
    const parsed =
      kind === 'skills' || kind === 'award'
        ? parseRowSection(sectionLines, kind, st)
        : kind === 'summary'
          ? parseParagraphSection(sectionLines, kind, st)
          : parseBlockSection(sectionLines, kind, st);
    if (parsed === null) {
      st.items.length = before;
      if (sectionLines.some((l) => !isLayoutOnly(l.code))) {
        st.warn(`line ${headLine.no}: entries in section "${heading}" could not be read; it is kept as written and not imported`);
      }
      sections.push({ kind: 'static', heading, raw: rawSection });
      return;
    }
    used.add(kind);
    sections.push({ kind: 'content', section: kind, heading, headingRaw: `${headLine.code}\n`, ...parsed });
  });

  return {
    items: st.items,
    template: {
      version: 1,
      preamble,
      header,
      contactSeparator,
      sections,
      closing: '\\end{document}\n',
    },
    warnings: st.warnings,
  };
}
