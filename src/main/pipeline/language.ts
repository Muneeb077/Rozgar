import type { JobLang } from '../../shared/contracts';

/**
 * Local English/French detection (R7) with stop-word counts — deterministic, no model, no AI call.
 *
 * Canadian postings are often bilingual, and French postings often open with an English company
 * boilerplate. So the text is split into paragraphs, each paragraph is labelled, and the result is `en`
 * when English paragraphs make up a real share of the posting (a bilingual posting with an English
 * section counts as `en`), `fr` when French dominates, and `unknown` when there is too little signal.
 */

const EN_WORDS = new Set([
  'the', 'and', 'to', 'of', 'in', 'for', 'with', 'you', 'we', 'our', 'your', 'is', 'are', 'will', 'be', 'this',
  'that', 'as', 'an', 'at', 'from', 'by', 'have', 'has', 'who', 'what', 'or', 'it', 'its', 'they', 'their', 'can',
  'all', 'about', 'more', 'work', 'team', 'experience', 'skills', 'role', 'help', 'build', 'join', 'looking',
  'strong', 'ability', 'which', 'would', 'should', 'into', 'across', 'within', 'including', 'opportunity',
  'responsibilities', 'requirements', 'what', 'where', 'when', 'how', 'were', 'been', 'being', 'also', 'other',
  'company', 'customers', 'years', 'working', 'new', 'not', 'if', 'than', 'these', 'those', 'such', 'us',
]);

const FR_WORDS = new Set([
  'le', 'la', 'les', 'des', 'du', 'de', 'et', 'est', 'pour', 'avec', 'dans', 'nous', 'vous', 'une', 'un', 'sur',
  'au', 'aux', 'qui', 'que', 'ou', 'par', 'votre', 'vos', 'notre', 'nos', 'sont', 'etre', 'plus', 'ce', 'cette',
  'ces', 'ses', 'son', 'sa', 'leur', 'leurs', 'il', 'elle', 'ils', 'elles', 'mais', 'aussi', 'tres', 'tout',
  'tous', 'toutes', 'equipe', 'poste', 'experience', 'competences', 'emploi', 'travail', 'entreprise', 'afin',
  'ainsi', 'chez', 'lors', 'selon', 'sans', 'sous', 'entre', 'vers', 'depuis', 'dont', 'chaque', 'votre',
  'responsabilites', 'exigences', 'atouts', 'connaissance', 'capacite', 'maitrise', 'francais', 'anglais',
  'nous', 'serez', 'aurez', 'possedez', 'clientele', 'offrons', 'cherchons', 'recherchons', 'joindre', 'rejoindre',
  'temps', 'plein', 'annees', 'etes', 'avez', 'faire', 'dun', 'dune', 'lequipe', 'lentreprise', 'qu', 'nest',
]);

/** Words in both sets carry no signal. */
const SHARED = new Set([...EN_WORDS].filter((w) => FR_WORDS.has(w)));

/** Characters only French text uses in quantity. */
const FR_CHARS = /[éèêëàâçùûôîïœ]/g;

interface Counts {
  en: number;
  fr: number;
  words: number;
}

function count(text: string): Counts {
  const lower = text.toLowerCase();
  const frChars = (lower.match(FR_CHARS) ?? []).length;
  const words = lower
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/['’]/g, '')
    .split(/[^a-z]+/)
    .filter((w) => w !== '');
  let en = 0;
  let fr = 0;
  for (const w of words) {
    if (SHARED.has(w)) continue;
    if (EN_WORDS.has(w)) en++;
    else if (FR_WORDS.has(w)) fr++;
  }
  // Accented letters are a strong French signal (English loanwords like `résumé` are rare).
  fr += Math.floor(frChars / 3);
  return { en, fr, words: words.length };
}

type Label = 'en' | 'fr' | 'none';

function label(c: Counts): Label {
  if (c.en >= 2 && c.en > c.fr * 1.5) return 'en';
  if (c.fr >= 2 && c.fr > c.en * 1.5) return 'fr';
  return 'none';
}

/** Share of English words a posting needs to count as bilingual-with-English rather than French. */
export const MIN_ENGLISH_SHARE = 0.35;

/** Max characters examined; detection is stable long before this. */
const MAX_CHARS = 60_000;

export function detectLanguage(title: string, description: string): JobLang {
  const text = description.slice(0, MAX_CHARS);
  const paragraphs = text.split(/\n\s*\n|\n(?=[-•*] )/).filter((p) => p.trim() !== '');
  let enWords = 0;
  let frWords = 0;
  for (const p of paragraphs) {
    const c = count(p);
    const l = label(c);
    if (l === 'en') enWords += c.words;
    else if (l === 'fr') frWords += c.words;
  }
  const titleLabel = label(count(title));
  const titleFrench = titleLabel === 'fr' || /\(e\)|\b\w+\(ne\)/i.test(title);

  if (enWords + frWords < 15) {
    // Too little paragraph signal (short snippet): fall back to the whole text plus the title.
    const all = count(`${title}\n${text}`);
    const l = label(all);
    if (l !== 'none') return l;
    if (titleFrench) return 'fr';
    return all.en + all.fr === 0 ? 'unknown' : all.en >= all.fr ? 'en' : 'fr';
  }
  if (frWords === 0) return 'en';
  if (enWords === 0) return 'fr';
  const enShare = enWords / (enWords + frWords);
  // A French title with a mostly French body is French even if an English boilerplate is attached.
  if (titleFrench && enShare < 0.5) return 'fr';
  return enShare >= MIN_ENGLISH_SHARE ? 'en' : 'fr';
}
