/**
 * A streaming XML tag scanner and rewriter for the Tracker.xlsx guard (B1-B06). Linear, quote-,
 * comment- and CDATA-aware, and strict where ExcelJS's parser (saxes) is strict: end tags must match,
 * DOCTYPE / entity declarations and NUL bytes are refused.
 *
 * Input is fed as latin1 strings (one char per byte: tags are ASCII, so a multi-byte UTF-8 sequence is
 * never split or changed) and the output — the same text with some elements dropped, held back or
 * replaced — goes to `sink` in the same encoding, so bytes the handler keeps pass through unchanged.
 */

export class TooLarge extends Error {}
export class Corrupt extends Error {}

/** Longest single tag (between `<` and `>`) the scanner buffers; real tracker tags are tiny. */
export const MAX_TAG_CHARS = 1024 * 1024;
/** Deepest element nesting accepted (real parts nest < 15 deep). */
const MAX_DEPTH = 256;
/** Largest element a handler may hold back (`'hold'`) before deciding. */
const MAX_HOLD_CHARS = 2 * MAX_TAG_CHARS;

export interface Tag {
  /** Qualified name as written (`x14:dataValidation`): ExcelJS matches these literally. */
  name: string;
  /** Without the prefix (`dataValidation`): counting by it errs on the safe side. */
  local: string;
  /** Everything between `<` and `>`, without a trailing `/`. */
  body: string;
  selfClosing: boolean;
}

/**
 * What happens to an element (start tag through its end tag):
 * keep it, drop it with everything inside, replace its start tag with `replace`, hold it back
 * until its end tag and let `onHeldEnd` decide, or `rebuild` it: nothing of it is written (or buffered)
 * and `onRebuildEnd` supplies the whole element at its end tag (the handler builds it from the events).
 */
export type Action = 'keep' | 'drop' | 'hold' | 'rebuild' | { replace: string };

export interface TagHandler {
  onTag(tag: Tag): Action | void;
  /** End tag of a non-empty element (not called for `<x/>`). */
  onEndTag(name: string, local: string): void;
  /**
   * Text (and CDATA, with `cdata` true) between tags, only while `capturing` is true. ExcelJS's SAX
   * adapter ignores CDATA sections, so a handler that mirrors what ExcelJS reads skips those.
   */
  onText(text: string, cdata?: boolean): void;
  capturing: boolean;
  /** A held element ended: true keeps it, false drops it, a string replaces it. */
  onHeldEnd?(): boolean | string;
  /** A rebuilt element ended (after `onEndTag`): the text written in its place. */
  onRebuildEnd?(): string;
}

/** A handler that only checks the part (well-formedness, no DOCTYPE). */
export const NO_HANDLER: TagHandler = { capturing: false, onTag() {}, onEndTag() {}, onText() {} };

const S = { Text: 0, Open: 1, Tag: 2, Comment: 3, Cdata: 4, Pi: 5 } as const;
type State = (typeof S)[keyof typeof S];
const MODE_KEEP = 0;
const MODE_DROP = 1;
const MODE_HOLD = 2;
const MODE_REBUILD = 3;

export class XmlRewriter {
  #state: State = S.Text;
  #head = '';
  #buf = '';
  #quote = 0;
  #carry = '';
  #names: string[] = [];
  #modes: number[] = [];
  #drop = 0;
  #hold: string | null = null;

  constructor(
    private readonly h: TagHandler,
    private readonly sink: ((s: string) => void) | null = null,
  ) {}

  #emit(s: string): void {
    if (s === '' || this.#drop > 0) return;
    if (this.#hold !== null) {
      this.#hold += s;
      if (this.#hold.length > MAX_HOLD_CHARS) throw new TooLarge();
    } else this.sink?.(s);
  }

  feed(s: string): void {
    // Not XML 1.0, and how UTF-16 (or a zero-filled bomb) looks: refused before anything is parsed.
    if (s.includes('\0')) throw new TooLarge();
    let i = 0;
    const n = s.length;
    while (i < n) {
      switch (this.#state) {
        case S.Text: {
          const lt = s.indexOf('<', i);
          const end = lt === -1 ? n : lt;
          if (end > i) {
            const text = s.slice(i, end);
            if (this.h.capturing) this.h.onText(text);
            this.#emit(text);
          }
          if (lt === -1) return;
          this.#state = S.Open;
          this.#head = '';
          i = lt + 1;
          break;
        }
        case S.Open: {
          if (this.#head === '') {
            if (s[i] === '?') {
              this.#state = S.Pi;
              this.#carry = '';
              this.#emit('<?');
              i += 1;
              break;
            }
            if (s[i] !== '!') {
              this.#state = S.Tag;
              this.#buf = '';
              this.#quote = 0;
              break;
            }
          }
          this.#head += s[i];
          i += 1;
          const h = this.#head;
          if (h === '!--') {
            this.#state = S.Comment;
            this.#carry = '';
            this.#emit('<!--');
          } else if (h === '![CDATA[') {
            this.#state = S.Cdata;
            this.#carry = '';
            this.#emit('<![CDATA[');
          } else if (!'!--'.startsWith(h) && !'![CDATA['.startsWith(h)) {
            // <!DOCTYPE, <!ENTITY, ...: never in a real workbook part; entities are an expansion risk.
            throw new TooLarge();
          }
          break;
        }
        case S.Tag: {
          let j = i;
          let q = this.#quote;
          for (; j < n; j++) {
            const c = s.charCodeAt(j);
            if (q !== 0) {
              if (c === q) q = 0;
            } else if (c === 0x22 || c === 0x27) q = c;
            else if (c === 0x3e) break;
          }
          this.#quote = q;
          this.#buf += s.slice(i, j);
          if (this.#buf.length > MAX_TAG_CHARS) throw new TooLarge();
          if (j === n) return;
          i = j + 1;
          this.#endTag();
          break;
        }
        case S.Comment:
        case S.Cdata:
        case S.Pi: {
          const term = this.#state === S.Comment ? '-->' : this.#state === S.Cdata ? ']]>' : '?>';
          const rest = s.slice(i);
          const hay = this.#carry + rest;
          const at = hay.indexOf(term);
          if (at === -1) {
            if (this.#state === S.Cdata && this.h.capturing) this.h.onText(rest, true);
            this.#emit(rest);
            this.#carry = hay.slice(-(term.length - 1));
            return;
          }
          const consumed = at + term.length - this.#carry.length;
          if (this.#state === S.Cdata && this.h.capturing) this.h.onText(hay.slice(this.#carry.length, at), true);
          this.#emit(s.slice(i, i + consumed));
          this.#carry = '';
          this.#state = S.Text;
          i += consumed;
          break;
        }
      }
    }
  }

  /** Call after the last chunk: the part must end outside any tag, with every element closed. */
  end(): void {
    if (this.#state !== S.Text || this.#names.length !== 0) throw new Corrupt();
  }

  #endTag(): void {
    const body = this.#buf;
    this.#buf = '';
    this.#state = S.Text;
    const raw = `<${body}>`;
    if (body.startsWith('/')) {
      const name = tagName(body.slice(1));
      const top = this.#names.pop();
      const mode = this.#modes.pop();
      if (top !== name) throw new Corrupt();
      this.h.onEndTag(name, localName(name));
      if (mode === MODE_DROP) {
        this.#drop -= 1;
        return;
      }
      if (mode === MODE_REBUILD) {
        this.#drop -= 1;
        this.#emit(this.h.onRebuildEnd?.() ?? '');
        return;
      }
      this.#emit(raw);
      if (mode === MODE_HOLD) {
        const held = this.#hold ?? '';
        this.#hold = null;
        const verdict = this.h.onHeldEnd?.() ?? true;
        this.#emit(verdict === true ? held : verdict === false ? '' : verdict);
      }
      return;
    }
    const selfClosing = body.endsWith('/');
    const inner = selfClosing ? body.slice(0, -1) : body;
    const name = tagName(inner);
    if (name === '') throw new Corrupt();
    const action = this.h.onTag({ name, local: localName(name), body: inner, selfClosing }) ?? 'keep';
    let mode = MODE_KEEP;
    // An empty element to rebuild has no events to rebuild it from: handlers `replace` those instead.
    if (action === 'drop' || (action === 'rebuild' && selfClosing)) mode = MODE_DROP;
    else if (action === 'rebuild') mode = MODE_REBUILD;
    else if (action === 'hold' && !selfClosing && this.#hold === null && this.#drop === 0) {
      mode = MODE_HOLD;
      this.#hold = raw;
    } else this.#emit(typeof action === 'object' ? action.replace : raw);
    if (selfClosing) return;
    if (this.#names.length >= MAX_DEPTH) throw new TooLarge();
    this.#names.push(name);
    this.#modes.push(mode);
    if (mode === MODE_DROP || mode === MODE_REBUILD) this.#drop += 1;
  }
}

function isSpace(c: number): boolean {
  return c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
}

export function tagName(body: string): string {
  let i = 0;
  while (i < body.length && !isSpace(body.charCodeAt(i)) && body[i] !== '/') i++;
  return body.slice(0, i);
}

/** `x:c` → `c`. */
export function localName(name: string): string {
  const colon = name.lastIndexOf(':');
  return colon === -1 ? name : name.slice(colon + 1);
}

/** Parses `name="value"` pairs after the tag name (values raw, still escaped). Malformed or duplicate → Corrupt. */
export function attributes(body: string): Map<string, string> {
  const out = new Map<string, string>();
  let i = tagName(body).length;
  const n = body.length;
  for (;;) {
    while (i < n && isSpace(body.charCodeAt(i))) i++;
    if (i >= n) return out;
    const start = i;
    while (i < n && body[i] !== '=' && !isSpace(body.charCodeAt(i))) i++;
    const name = body.slice(start, i);
    while (i < n && isSpace(body.charCodeAt(i))) i++;
    if (name === '' || body[i] !== '=') throw new Corrupt();
    i++;
    while (i < n && isSpace(body.charCodeAt(i))) i++;
    const q = body[i];
    if (q !== '"' && q !== "'") throw new Corrupt();
    const close = body.indexOf(q, i + 1);
    if (close === -1) throw new Corrupt();
    const value = body.slice(i + 1, close);
    if (out.has(name) || value.includes('<')) throw new Corrupt();
    out.set(name, value);
    i = close + 1;
  }
}

/** Rebuilds a start tag from its name and (raw, escaped) attribute values. */
export function startTag(name: string, attrs: Map<string, string>, selfClosing: boolean): string {
  let s = `<${name}`;
  for (const [k, v] of attrs) s += v.includes('"') ? ` ${k}='${v}'` : ` ${k}="${v}"`;
  return `${s}${selfClosing ? '/>' : '>'}`;
}

export function decodeXmlText(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|lt|gt|amp|quot|apos);/g, (_m, e: string) => {
    switch (e) {
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'amp':
        return '&';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
    }
    const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
  });
}

export function escapeXml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&apos;'));
}

/** The text of a raw (latin1 view of UTF-8, escaped) attribute value or element content. */
export function textOf(raw: string): string {
  return decodeXmlText(/[\u0080-\uffff]/.test(raw) ? Buffer.from(raw, 'latin1').toString('utf8') : raw);
}

/** `text` escaped and in the scanner's latin1 view of UTF-8 (the inverse of `textOf`). */
export function rawOf(text: string): string {
  const escaped = escapeXml(text);
  return /[\u0080-\uffff]/.test(escaped) ? Buffer.from(escaped, 'utf8').toString('latin1') : escaped;
}
