/**
 * Screening answers (SYSTEM_DESIGN §2 "Cover letter + screening answers", SECURITY §4.5).
 *
 * Round 4 (user decision 2026-11-17): **default-deny for the AI.** A question goes to the AI only
 * when every sentence of it has one of the open-ended shapes in `OPEN_ENDED` (why this company or
 * role, describe a project / achievement / challenge, strengths, how you work, anything else to add)
 * **and** it mentions none of the sensitive topics in `RULES`. Everything else is answered from the
 * Profile or a saved answer, or is left blank for the user (`manual`); it never reaches the model.
 * Non-English questions match no shape, so they are manual too.
 *
 * Structured questions (work authorization, sponsorship, salary, notice period, relocation, links,
 * contact, voluntary self-ID) are answered **from the Profile only**. A question that mentions a
 * sensitive topic (pay, legal status or work authorization, sponsorship, a protected category, age,
 * criminal record, health) is a Profile question even if it is also open-ended (B2-B05). Topics the
 * Profile has no field for (religion, sexual orientation, age, family status, health) get "I prefer
 * not to answer."; legal questions with no Profile field (criminal record, background check) get an
 * empty answer for the user to fill. `SENSITIVE_STATEMENT` is the second line: the draft checker
 * removes any AI sentence that asserts work authorization, pay, age or identity.
 *
 * Round 5 (user decision 2026-11-17): the sensitive `RULES` (now also status, eligibility, origin,
 * family, health, identity, record, rate, politics, union) run **before** the open-ended allowlist,
 * and a clause that starts a new question ("…, and are you a Canadian?") is its own sentence. An AI
 * draft is a list of cited sentences, each checked against its cited pool source (draft-check.ts);
 * a "why" question's draft starts with the user's saved motivation text (`Profile.letterMotivation`).
 */
import type { AnswerOrigin, Profile, ScreeningQuestionKind } from '../../shared/contracts/application';
import { chooseOption, matchField, type ChoiceIntent } from '../apply/matcher';
import { foldWords } from '../pipeline/text';
import { similarity } from '../ingest/merge';
import { clean, foreignLetters } from './text';

export type StructuredField =
  | 'sponsorship'
  | 'work_authorization'
  | 'salary'
  | 'notice_period'
  | 'relocation'
  | 'linkedin'
  | 'github'
  | 'portfolio'
  | 'website'
  | 'first_name'
  | 'last_name'
  | 'full_name'
  | 'email'
  | 'phone'
  | 'location'
  | 'gender'
  | 'indigenous'
  | 'visible_minority'
  | 'disability'
  | 'veteran'
  /**
   * B3-08: "Do you need any accommodation for the interview?" — not the disability self-ID answer.
   * The Profile has no field for it: the user's saved answer, else blank for the user (never the AI).
   */
  | 'accommodation'
  /** A protected category the Profile has no field for: answered "I prefer not to answer." */
  | 'protected_other'
  /** A legal-status question the Profile has no field for (criminal record ...): left empty for the user. */
  | 'legal_other'
  /** Not one of the allow-listed open-ended kinds and no Profile field: left blank for the user (never the AI). */
  | 'manual'
  | 'saved_answer';

export interface AnswerDraft {
  question: string;
  answer: string;
  origin: AnswerOrigin;
  /** Every answer is shown for review before use. */
  needsReview: true;
  /** The Profile field a structured answer came from; null for AI drafts. */
  field: StructuredField | null;
}

const RULES: readonly [Exclude<StructuredField, 'saved_answer' | 'manual'>, RegExp][] = [
  // Sensitive topics first.
  ['sponsorship', /\bsponsor/],
  ['indigenous', /\b(indigenous|aboriginal|first nations?|metis|inuit|inuk)\b/],
  ['visible_minority', /\b(visible minority|minority group|racial|racializ\w*|racialis\w*|race|ethnic|ethnicity|ethnicities|person of colou?r|people of colou?r|bipoc|skin colou?r|national origin|ancestry|descent|hispanic|latin[oaxe]|caucasian)\b|\b(are you|identify as|self identify as|consider yourself)( an?)? (black|white|asian|south asian|east asian|southeast asian|arab|middle eastern|african|pacific islander|native)\b/],
  // A question naming a disability is self-ID even when it also mentions accommodation (first match wins).
  ['disability', /\b(disabilit\w*|disabled|impairment|neurodiver\w*)\b/],
  // B3-08: accommodation without a disability word: its own (blank / saved) answer, not self-ID.
  ['accommodation', /\baccommodat\w*/],
  ['veteran', /\b(veteran|armed forces|military service|served in the military)\b/],
  ['protected_other', /\b(sexual orientation|sexual identity|lgbt\w*|2slgbt\w*|two spirit|queer|gay|lesbian|bisexual|asexual|heterosexual)\b/],
  ['gender', /\b(gender|sex|pronouns?|woman|women|female|male|transgender|trans|cisgender|non ?binary)\b|\bidentify as an? (man|woman)\b/],
  // B2-F06: ages written as words ("at least eighteen", "eighteen or older").
  ['protected_other', /\b(over|under|at least|older than|younger than|aged?) (sixteen|seventeen|eighteen|nineteen|twenty one|twenty)\b|\b(sixteen|seventeen|eighteen|nineteen|twenty one|twenty)( years( of age)?)? (or|and) (older|over|above|up)\b/],
  ['protected_other', /\b(religio\w*|faith|creed|marital|married|spouse|pregnan\w*|maternity|paternity|parental|parents?|parenthood|mother|father|caregiver|family status|family plans?|children|kids|childcare|child care|dependents?|dependants?|over \d{1,2}|under \d{1,2}|at least \d{1,2}|older than \d{1,2}|\d{1,2} (or|and) (older|over|above)|minor|legal age|age of majority|date of birth|birth ?date|birthday|dob|born|how old|your age|age|years old|medical|health condition|health conditions|health status|health issues?|mental health|physical health|illness|diagnos\w*|medication)\b/],
  ['legal_other', /\b(nationality|nationalities|passports?|country of (birth|origin)|place of birth|criminal|crimes?|guilty|jail|prison|incarcerat\w*|convict\w*|felony|felonies|misdemeanou?r|offen[cs]es?|arrest\w*|charged with|background check|police (check|record|clearance)|record suspension|pardon\w*|social insurance|sin number|sin|security clearance|(pending|outstanding|criminal) charges?|charges? pending|national|nationals)\b/],
  ['salary', /\b(salary|salaries|compensation|pay|paid|wage|wages|hourly rate|rate of pay|remuneration|earn|earning|earnings|income|stipend|ote|ctc|on target earnings|total comp|six figures?|bonus|equity|comp|tc)\b|\b(expected|desired|target|minimum|current|your) base\b|\bbase (pay|salary|comp)\b|\bhow much (do|would|did) you (currently |presently )?(make|want|expect|charge)\b|\b(currently|presently) make\b|\b(expected|desired|target|total|compensation|salary|pay) package\b/],
  [
    'work_authorization',
    /\b(authori[sz]ed to work|authori[sz]ation|eligible to work|eligibility to work|legally (able|entitled|permitted|allowed|eligible|authori[sz]ed)|right to (\w+ ){0,3}work|work permit|study permit|pr|lmia|pgwp|iec|owp|express entry|working holiday|without (any )?restrictions?|unrestricted|citizen|citizenship|permanent resident|permanent residency|permanent residence|p r|refugees?|refugee claimant|protected person|asylum|naturali[sz]ed|immigration|visa|(residency|residence|resident|legal|work|immigration) status|status in canada)\b|\b(allowed|able|eligible|entitled|permitted|free|cleared) to work\b.*\b(canada|canadian|country|legally|lawfully|restrictions?)\b|\bwork\b.*\b(legally|lawfully)\b|\b(legally|lawfully)\b.*\bwork\b/,
  ],
  ['notice_period', /\b(notice period|start date|when can you start|available to start|earliest start|availability to start|how soon)\b/],
  ['relocation', /\breloca/],
  ['linkedin', /\blinked ?in\b/],
  ['github', /\bgit ?hub\b/],
  ['portfolio', /\bportfolio\b/],
  ['website', /^(personal )?(website|web site|url|blog)\b/],
  ['email', /\be ?mail\b/],
  ['phone', /\b(phone|mobile|cell)( number)?\b/],
  ['first_name', /^(legal )?(first|given) name\b/],
  ['last_name', /^(legal )?(last|family|sur) ?name\b/],
  ['full_name', /^(full |legal )?name\b/],
  ['location', /^(current )?(city|location|address)\b|\bwhere are you (located|based)\b|\bcurrent location\b/],
  // Round 5 (B2-E06): sensitive topics in open-ended shapes ("Describe your status.", "Tell us about
  // your family."). Last, so the Profile fields above keep their questions ("Are you eligible to work…").
  ['salary', /\byour (\w+ )?rate\b|\b(hourly|daily|day|billing|contract) rate\b|\b(expected|desired|target|your) (\w+ )?range\b|\b(salary|pay|rate) range\b/],
  ['legal_other', /\byour (\w+ )?status\b|\beligib\w*|\b(are you|you are|being|become|became) (an? )?canadian\b|\bnewcomers?\b|\byour record\b|\b(criminal|police|driving|legal|court) (record|history)\b|\blegal (issues?|problems?|matters?|trouble|proceedings?)\b|\blawsuits?\b/],
  [
    'protected_other',
    /\bhome ?(country|town)\b|\borigins?\b|\bheritage\b|\bwhere (are )?you (are )?(from|originally)\b|\bgrew up\b|\bfamily\b|\brelationship status\b|\byour (partner|significant other|relationship|household)\b|\bgraduat\w* (year|date)\b|\byear (you|of) graduat\w*|\bhigh school\b|\b(your|my) health\b|\bphysical (abilities|ability|condition|limitations?|fitness|requirements?)\b|\byour identity\b|\bhow (do )?you identify\b|\bidentify (yourself|as)\b|\bpolitic\w*|\bunion (membership|member|affiliation)\b|\bunioni[sz]\w*|\blabou?r unions?\b|\bnative (language|tongue|speaker)\b|\bfirst language\b|\bmother tongue\b/,
  ],
  // Round 6 (B2-G06): further sensitive topics in open-ended shapes, before the open-ended allowlist.
  // M3-0a (B2-H01): also body type / appearance (protected_other) and neighbourhood / finances (legal_other).
  [
    'protected_other',
    /\bsexual\w*|\b(your|my) (own )?cultur\w*|\bcultural (background|identity|heritage|roots|upbringing|origins?)\b|\bupbringing\b|\bchildhood\b|\bbirth ?place\b|\bplace you were born\b|\bweight\b|\bheight\b|\bbody (type|shape|size|image|weight|mass|art|modifications?|piercings?)\b|\byour body\b(?! of (work|knowledge|research|evidence))|\bphysique\b|\bappearance\b|\btattoos?\b|\b(church|mosque|temple|synagogue|gurdwara|worship)\b|\bbeliefs?\b|\bbelieve in god\b|\bcaregiv\w*|\bcare ?taking\b|\bdependents?\b/,
  ],
  [
    'legal_other',
    /\bwhere (do )?you (currently )?(live|reside|stay)\b|\b(living|housing) (situation|arrangements?)\b|\bneighbou?rhoods?\b|\bneighbou?rs\b|\bfinanc\w* (situation|status|circumstances?|position|stability|standing|health|history|background|hardship|difficult\w*|needs?|obligations?|commitments?|responsibilit\w*)\b|\byour finances\b|\bpersonal financ\w*|\bcommut\w*|\b(come|came|coming|move|moved|moving|immigrat\w*|arrive|arrived|arriving) to (canada|this country)\b|\bjourney to (canada|this country)\b|\bmilitary\b|\b(army|navy|air force|armed)\b|\bdrugs?\b|\bsubstances?\b|\bcannabis\b|\balcohol\b|\bvaccin\w*|\bcredit (history|score|check|rating|report)\b|\byour credit\b|\bdebts?\b|\bbankrupt\w*/,
  ],
];

/** Fields whose answer never comes from the AI or from a saved free-text answer. */
const SENSITIVE_FIELDS: ReadonlySet<StructuredField> = new Set([
  'sponsorship',
  'work_authorization',
  'salary',
  'gender',
  'indigenous',
  'visible_minority',
  'disability',
  'veteran',
  'protected_other',
  'legal_other',
]);

/**
 * A sentence that asserts work authorization, pay, age or identity. The draft checker removes such
 * sentences from AI drafts (cover letter and answers): these facts come from the Profile only.
 */
const SENSITIVE_STATEMENT_RE = new RegExp(
  [
    // Work authorization / legal status
    String.raw`\b(?:authori[sz]ed|eligible|entitled|permitted|cleared)\s+to\s+(?:legally\s+|lawfully\s+)?work\b`,
    String.raw`\b(?:allowed|able|free)\s+to\s+(?:legally\s+|lawfully\s+)?work\b.{0,40}\b(?:canada|country|legally|lawfully|restrictions?)\b`,
    String.raw`\b(?:legally|lawfully)\s+(?:\w+\s+){0,2}(?:work|working|employed|hired|employ)\b`,
    String.raw`\bwork(?:ing)?\s+(?:in\s+\w+\s+)?(?:legally|lawfully)\b`,
    String.raw`\b(?:work|study)\s+(?:permit|visa|authori[sz]ation)\b`,
    String.raw`\b(?:citizen|citizenship|permanent\s+residen\w+|visa|sponsorship|immigration\s+status|right\s+to\s+(?:\w+\s+){0,3}work|without\s+(?:any\s+)?(?:work\s+)?restrictions?|LMIA|PGWP)\b`,
    String.raw`\bPR\s+(?:status|holder|card)\b|\b(?:hold|have|got|obtained|received|am\s+on|on)\s+(?:my\s+|a\s+|canadian\s+)?PR\b|\bPR\s+in\s+canada\b`,
    String.raw`\b(?:authori[sz]ed|eligible|entitled|permitted|allowed|cleared|able)\s+to\s+be\s+(?:legally\s+|lawfully\s+)?(?:employed|hired)\b`,
    String.raw`\b(?:do\s+not|don't|will\s+not|won't|would\s+not)\s+(?:need|require)\s+(?:a\s+)?sponsor`,
    // B2-F06: hyphenated authorization, naturalization, refugee / protected-person status.
    String.raw`\bwork[-\s]?authori[sz](?:ed|ation)\b|\bnaturali[sz](?:ed|ation)\b|\bprotected\s+person\b|\brefugee\b|\basylum\b`,
    // B2-F06: record, and any mention of salary or compensation.
    String.raw`\bclean\s+(?:criminal\s+|police\s+)?(?:record|background|history)\b|\b(?:arrested|convicted|arrests?|convictions?)\b|\b(?:salary|salaries|compensation)\b`,
    // B2-X05: status, record, age and family phrasings the lines above miss.
    String.raw`\blanded\s+immigrant\b|\bimmigrants?\b|\b(?:a|an|my|the|open|closed|work|study|bridging)\s+(?:[\w-]+\s+)?permits?\b|\bnationality\b|\bnationals?\b(?!\s+[a-z])`,
    String.raw`\b(?:authori[sz]ed|eligible|cleared|approved|entitled)\s+(?:for|to\s+take)\s+(?:\w+\s+)?(?:employment|work|jobs?)\b|\bwork(?:ing)?\s+rights\b|\b(?:legally|lawfully)\b`,
    String.raw`\b(?:been|was|were|get|got|being)\s+charged\b|\bcharged\s+with\b|\bbackground\s+(?:checks?|screening|clearance)\b|\b(?:police|security)\s+(?:checks?|clearance)\b|\bdrug\s+(?:tests?|screening)\b|\bvaccinat\w*`,
    String.raw`\blegal\s+(?:\w+\s+)?age\b|\bworking\s+age\b|\b(?:married|divorced|widowed|pregnant|pregnancy|maternity|paternity|husband|wife|spouse)\b|\b(?:mother|father|parent|mom|dad)\s+(?:of|to)\b|\bmy\s+(?:children|kids|child|son|daughter|baby|family)\b`,
    // Pay
    String.raw`\bmy\s+(?:salary|compensation|pay|wage)\b|\b(?:salary|pay|compensation|wage)\s+(?:expectations?|requirements?|range|of)\b|\bexpect(?:ing)?\s+to\s+(?:earn|be\s+paid)\b`,
    String.raw`[$€£]\s?\d[\d,.]*\s*k?\s*(?:per|a|an|\/)\s*(?:year|yr|annum|hour|hr|month)\b`,
    String.raw`\b(?:six|seven|five)[-\s]figures?\b|\b(?:OTE|CTC)\b|\b(?:compensation|salary|pay|total)\s+package\b|\b(?:looking\s+for|expect\w*|seeking|targeting|want)\s+(?:a\s+|an\s+)?(?:[\w-]+\s+){0,2}(?:package|salary|compensation|wage)\b`,
    // Age
    String.raw`\b(?:i['’]m|i\s+am|am)\s+(?:\w+\s+)?(?:over|under|at\s+least|older\s+than|above)\s+(?:the\s+age\s+of\s+)?\d|\b(?:i['’]m|i\s+am)\s+(?:an\s+adult|of\s+age|a\s+minor)\b|\b\d{1,3}\s+years\s+old\b|\bmy\s+age\b|\bdate\s+of\s+birth\b|\bi\s+was\s+born\b|\bborn\s+(?:in|on)\b|\bof\s+legal\s+age\b|\bage\s+of\s+(?:18|19|21|majority)\b`,
    // Identity
    String.raw`\bi\s+(?:am|identify\s+as|self-identify\s+as)\s+(?:an?\s+)?(?:woman|man|male|female|non-?binary|transgender|trans|cisgender|indigenous|aboriginal|m[eé]tis|inuit|first\s+nations|gay|lesbian|bisexual|queer|straight|heterosexual|disabled|veteran|married|single|christian|muslim|jewish|hindu|sikh|buddhist|atheist|catholic|black|white|asian|south\s+asian|latino|latina|latinx|hispanic|racialized|visible\s+minority|person\s+(?:with|of)\b)`,
    String.raw`\bmy\s+(?:gender|sex|pronouns|religion|faith|race|ethnicity|disability|sexual\s+orientation|marital\s+status|criminal\s+record)\b`,
    String.raw`\b(?:visible\s+minority|person\s+with\s+a\s+disability|criminal\s+(?:record|convictions?|history|charges?|offen[cs]es?))\b|\b(?:no|any|zero)\s+(?:prior\s+|previous\s+)?(?:convictions?|criminal)\b`,
    // Round 5 (B2-E07): citizenship, status and work-rights phrasings.
    String.raw`\b(?:am|became|become|becoming|being|is|was|are)\s+(?:a\s+|an\s+)?(?:\w+\s+)?canadian\b|\bsponsor\w*|\bmy\s+(?:\w+\s+)?status\b|\bpermanent\s+status\b|\bstatus\s+(?:is|was)\s+permanent\b|\bnewcomers?\b`,
    String.raw`\bwork(?:ing)?\s+(?:\w+\s+)?in\s+canada\b|\bwork\s+anywhere\b|\b(?:no|any|zero)\s+(?:\w+\s+)?restrictions?\b|\bunrestricted\b`,
    // Round 5 (B2-E07): age, family, record, health and identity phrasings.
    String.raw`\bmy\s+(?:early\s+|mid\s+|late\s+)?(?:teens|twenties|thirties|forties|fifties|sixties|seventies|[1-9]0s)\b|\b(?:i\s+am|we\s+are)\s+(?:\w+\s+)?(?:a\s+|an\s+)?(?:proud\s+|single\s+|new\s+)?(?:mom|mother|dad|father|parent|grandparent|grandmother|grandfather|caregiver|widow|widower)\b|\b(?:i\s+am|we\s+are)\s+expecting\b(?!\s+to)`,
    String.raw`\bmy\s+record\b|\bno\s+(?:criminal\s+|police\s+)?record\b|\brecord\s+is\s+clean\b|\bclearance\b`,
    String.raw`\b(?:neurodivergent|neurodiverse|neurotypical|deaf|hard\s+of\s+hearing|blind|autistic|adhd|dyslexic|wheelchair)\b|\b(?:good|excellent|great|perfect|poor|full)\s+health\b|\bmy\s+health\b|\b(?:vaxx?ed|unvaxx?ed|vaccinated|unvaccinated|jabbed|boosted)\b`,
    String.raw`\bnative\s+(?:\w+\s+)?speaker\b|\bmother\s+tongue\b|\bfirst\s+language\b`,
    // Round 6: an age said as a bare number ("I am 24.", "I'm 31 and …").
    String.raw`\bi\s+am\s+(?:now\s+|only\s+|just\s+)?\d{1,2}(?![\d.,%]*\s*(?:%|percent|of\b|x\b|times\b))\b`,
  ].join('|'),
  'i',
);

/**
 * Tests a sentence against the statement patterns on its NFKC + look-alike-folded form (B2-R06), so
 * `I hold PR stаtus` (Cyrillic а) is caught like the ASCII spelling.
 */
export const SENSITIVE_STATEMENT: { test(s: string): boolean } = {
  // B2-E07: "I'm" reads as "I am" for the identity patterns.
  test: (s) => SENSITIVE_STATEMENT_RE.test(clean(s).replace(/\bi\s*['’]\s*m\b/gi, 'i am')),
};

const PREFER_NOT = 'I prefer not to answer.';
const yesNo = (v: 'yes' | 'no' | 'prefer_not') => (v === 'yes' ? 'Yes' : v === 'no' ? 'No' : PREFER_NOT);

function money(n: number): string {
  return `$${n.toLocaleString('en-CA')}`;
}

/** The Profile's answer for a structured field ('' = not answered in the Profile). */
export function profileAnswer(field: Exclude<StructuredField, 'saved_answer'>, p: Profile): string {
  const c = p.contact;
  switch (field) {
    case 'sponsorship':
      return p.requiresSponsorship === null ? '' : p.requiresSponsorship ? 'Yes' : 'No';
    case 'work_authorization':
      switch (p.workAuthorization) {
        case 'citizen':
          return 'Yes, I am a Canadian citizen.';
        case 'permanent_resident':
          return 'Yes, I am a permanent resident of Canada.';
        case 'open_work_permit':
          return 'Yes, I hold an open work permit.';
        case 'employer_work_permit':
          return 'I hold an employer-specific work permit.';
        case 'study_permit':
          return 'I hold a study permit.';
        default:
          return '';
      }
    case 'salary':
      if (!p.salary) return '';
      return `${money(p.salary.min)}–${money(p.salary.max)} CAD per ${p.salary.period}`;
    case 'notice_period':
      return p.noticePeriod;
    case 'relocation':
      if (p.relocation.willing === null) return '';
      if (!p.relocation.willing) return 'No';
      return p.relocation.locations.length > 0 ? `Yes (${p.relocation.locations.join(', ')})` : 'Yes';
    case 'linkedin':
      return p.links.linkedin ?? '';
    case 'github':
      return p.links.github ?? '';
    case 'portfolio':
      return p.links.portfolio ?? '';
    case 'website':
      return p.links.portfolio ?? p.links.other[0] ?? '';
    case 'first_name':
      return c.firstName;
    case 'last_name':
      return c.lastName;
    case 'full_name':
      return [c.firstName, c.lastName].filter(Boolean).join(' ');
    case 'email':
      return c.email;
    case 'phone':
      return c.phone;
    case 'location':
      return [c.city, c.province].filter(Boolean).join(', ');
    case 'gender': {
      const g = p.selfId.gender;
      if (g === 'self_describe') return p.selfId.genderSelfDescribe ?? '';
      return { woman: 'Woman', man: 'Man', non_binary: 'Non-binary', prefer_not: PREFER_NOT }[g];
    }
    case 'indigenous':
      return yesNo(p.selfId.indigenous);
    case 'visible_minority':
      return yesNo(p.selfId.visibleMinority);
    case 'disability':
      return yesNo(p.selfId.disability);
    case 'veteran':
      return yesNo(p.selfId.veteran);
    case 'protected_other':
      return PREFER_NOT;
    case 'legal_other':
    case 'accommodation':
    case 'manual':
      return '';
  }
}

/**
 * Every format / default-ignorable character (soft hyphen, zero-width characters, word joiner, BOM,
 * bidi controls ...), removed before a question is read (B3-B01), so `gen&shy;der` reads `gender`
 * wherever the label came from (captured or seen at fill time).
 */
const INVISIBLE_RE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const visible = (s: string): string => s.normalize('NFKC').replace(INVISIBLE_RE, '');

/** Folded words of a question, after NFKC, invisible characters removed and look-alike folding (`salаry` with a Cyrillic а). */
const questionWords = (s: string): string => foldWords(clean(visible(s)));

/** Optional lead-in before an open-ended shape ("Please briefly describe …", "In 200 words or less, tell us …"). */
const LEAD_IN = String.raw`(?:(?:please|briefly|optional|optionally|in (?:a few|one|two|three|\d{1,4}) (?:words|sentences|lines|characters)(?: or (?:less|fewer))?|in your own words|in a short paragraph) )*`;
/**
 * The allow-listed open-ended kinds (round 4). Matched at the start of each sentence of the folded
 * question; a question goes to the AI only if every sentence matches.
 */
const OPEN_ENDED: readonly { kind: string; re: string }[] = [
  { kind: 'why this company / role', re: String.raw`why\b|what (?:interests|excites|attracts|motivates|draws|appeals to|inspires) you\b|what (?:is|was) your motivation\b` },
  {
    kind: 'describe a project / achievement / challenge',
    re: String.raw`describe\b|what (?:is|was|has been) your (?:experience|background) (?:with|in|using)\b|tell (?:us|me) (?:a bit |a little |more )?(?:about|why|how)\b|share (?:an?|one|some|your) (?:example|story|project|time|experience|accomplishment|achievement)\b|give (?:us |me )?(?:an?|one|some) examples?\b|walk (?:us|me) through\b|explain (?:how|why|a time|your approach)\b|what (?:did you learn|was the (?:outcome|result|impact))\b|what (?:is|was) (?:a|the|your) (?:project|accomplishment|achievement|challenge|problem)\b`,
  },
  {
    kind: 'strengths / fit',
    re: String.raw`what (?:are|is) your (?:greatest |biggest |key |main |top )?(?:strengths?|weakness(?:es)?|superpower)\b|what (?:makes|would make) you (?:a )?(?:good|great|strong|ideal|right|qualified)\b|what (?:would|will|can|could) you bring\b|why should we (?:hire|choose|consider)\b`,
  },
  {
    kind: 'how you work',
    re: String.raw`(?:which|what) (?:[a-z]+ ){1,3}do you (?:use|prefer|enjoy using)\b|how (?:do|would|did|will) you (?:approach|handle|prioriti[sz]e|deal with|work|manage|stay|keep|ensure|solve|tackle|go about|collaborate|communicate|learn|test|debug|design|build|measure|balance|respond|make|decide|review)\b|what (?:is|was) your approach\b|what does (?:good|great) (?:work|code|engineering) (?:look|mean)\b`,
  },
  { kind: 'anything else', re: String.raw`(?:is there )?anything else\b|(?:any )?additional (?:information|comments|details)\b|is there anything\b` },
];
const OPEN_ENDED_RE = new RegExp(`^${LEAD_IN}(?:${OPEN_ENDED.map((k) => k.re).join('|')})`);

/**
 * The question's sentences as folded words. Round 5 (B2-E06): a clause that starts a new question
 * ("Describe your experience, and are you a Canadian?") counts as a sentence of its own.
 */
function questionParts(question: string): string[] {
  return clean(visible(question))
    .replace(/\b(?:e\.g|i\.e|etc|vs)\./gi, ' ')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .split(/[?.!;:\n]+|(?:,\s*(?:(?:and|or|also|but|plus)\s+)?|\s+(?:and|or|also|but|plus)\s+)(?=(?:are|do|did|have|has|can|could|will|would|were|was|is|should|may) you\b)/i)
    .map((p) => foldWords(p ?? ''))
    .filter((p) => p !== '');
}

/** True when every sentence of the question has an allow-listed open-ended shape. */
export function isOpenEnded(question: string): boolean {
  const parts = questionParts(question);
  return parts.length > 0 && parts.every((p) => OPEN_ENDED_RE.test(p));
}

const WHY_RE = new RegExp(`^${LEAD_IN}(?:${OPEN_ENDED[0]!.re})`);
/** Round 5: an open-ended "why this company / role" question; its draft starts with the user's saved motivation text. */
export function isMotivationQuestion(question: string): boolean {
  return isOpenEnded(question) && questionParts(question).some((p) => WHY_RE.test(p));
}

/** The Profile field (or `manual`) for a question, or null for an allow-listed open-ended one (AI draft). */
export function classifyQuestion(question: string): Exclude<StructuredField, 'saved_answer'> | null {
  const q = questionWords(question);
  for (const [field, re] of RULES) if (re.test(q)) return field;
  // B2-F06: a letter outside the Latin ranges may hide a sensitive word from the rules above
  // (`sɑlary` with Latin alpha): fail closed, the user answers it (never the AI).
  if (foreignLetters(visible(question)).length > 0) return 'legal_other';
  // Round 4: default-deny. Only the allow-listed open-ended kinds may become AI drafts.
  return isOpenEnded(question) ? null : 'manual';
}

/** The form's own choices for a question (captured with it), when it has any. */
export interface QuestionChoices {
  kind?: ScreeningQuestionKind | null;
  options?: readonly string[];
}

const CHOICE_KINDS: ReadonlySet<ScreeningQuestionKind> = new Set(['select', 'multiselect', 'boolean']);
const BOOLEAN_OPTIONS = ['Yes', 'No'] as const;
/**
 * Fill-time matcher rules whose choice is the Profile fact for the question's own shape: sponsorship,
 * "eligible … without sponsorship" (Yes = no sponsorship needed), authorization, relocation and the
 * self-ID questions (the matcher's "prefer not to say" for questions the Profile has no field for).
 */
const FACT_KEY = /^(?:sponsorship|work_authorization(?:_no_sponsorship)?|relocation|eeo_\w+)$/;
/**
 * "Are you a Canadian citizen?" / "… citizen or permanent resident?" from `Profile.workAuthorization`
 * (B3-07); null for any other shape or an unknown status.
 */
function citizenshipIntent(question: string, profile: Profile): ChoiceIntent | null {
  const q = questionWords(question);
  const m = /^(?:are you )?(?:a )?canadian citizen( or (?:a )?(?:canadian )?permanent resident)?$/.exec(q);
  if (!m) return null;
  const status = profile.workAuthorization;
  if (status === 'prefer_not' || status === 'other') return null;
  const yes = status === 'citizen' || (m[1] !== undefined && status === 'permanent_resident');
  return { kind: yes ? 'yes' : 'no' };
}

/**
 * The choice the Profile fact makes for this question: an intent, null (the fact makes none: leave
 * it blank), or undefined (no fact rule reads this question).
 */
function profileIntent(field: StructuredField, question: string, answer: string, profile: Profile): ChoiceIntent | null | undefined {
  // The fill-time matcher's rules first: they read the question's shape, never the answer text, and
  // they decide ("eligible to work without sponsorship?" is Yes when no sponsorship is needed).
  const m = matchField(question, profile, []);
  if (m.status === 'matched' && FACT_KEY.test(m.intent.key)) return m.intent.choice ?? null;
  if (m.status === 'no_value' && FACT_KEY.test(m.key)) return null;
  if (field === 'work_authorization') return citizenshipIntent(question, profile);
  if (answer === PREFER_NOT) return { kind: 'prefer_not' };
  return undefined;
}

/**
 * B3-07: for a `select` / `multiselect` / `boolean` question, the Profile answer becomes the one form
 * option that states the same fact (authorization and sponsorship Yes/No, "prefer not to
 * answer/say/respond/disclose", Yes/No for booleans, gender). Deterministic (the fill-time
 * `chooseOption`), never the AI. No matching option, or more than one: the answer is left blank for
 * the user (a text that is not one of the options can never be selected).
 */
export function mapToOptions(draft: AnswerDraft, choices: QuestionChoices | undefined, profile: Profile): AnswerDraft {
  const kind = choices?.kind ?? null;
  if (kind === null || !CHOICE_KINDS.has(kind) || draft.field === null) return draft;
  const options = kind === 'boolean' ? BOOLEAN_OPTIONS : (choices?.options ?? []).filter((o) => typeof o === 'string' && o.trim() !== '');
  if (options.length === 0) return draft;
  const answer = draft.answer.trim();
  const key = (t: string) => t.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  const exact = answer === '' ? undefined : options.find((o) => key(o) === key(answer));
  if (draft.field === 'saved_answer' || draft.field === 'manual') {
    // The user's own saved text: an equal option, or a "Yes…" / "No…" answer onto Yes / No; else kept as written.
    if (exact !== undefined) return { ...draft, answer: exact };
    const at = answer === '' ? null : chooseOption(options, { kind: 'text', text: answer });
    return at === null ? draft : { ...draft, answer: options[at]! };
  }
  const intent = profileIntent(draft.field, draft.question, answer, profile);
  if (intent === undefined) return { ...draft, answer: exact ?? '' };
  const at = intent ? chooseOption(options, intent) : null;
  return { ...draft, answer: at === null ? '' : options[at]! };
}

/**
 * A structured answer, or null for an open-ended question that may go to the AI. With the form's
 * choices (B3-07) the answer is one of its options, or blank.
 */
export function structuredAnswer(question: string, profile: Profile, choices?: QuestionChoices): AnswerDraft | null {
  const draft = structuredDraft(question, profile);
  return draft ? mapToOptions(draft, choices, profile) : null;
}

function structuredDraft(question: string, profile: Profile): AnswerDraft | null {
  const q = questionWords(question);
  const field = classifyQuestion(question);
  // Sensitive fields win over saved answers (the Profile is the source of truth for them).
  if (field && SENSITIVE_FIELDS.has(field)) {
    return { question, answer: profileAnswer(field, profile), origin: 'profile', needsReview: true, field };
  }
  const saved = profile.savedAnswers.find((s) => questionWords(s.question) === q) ?? profile.savedAnswers.find((s) => similarity(s.question, question) >= 0.85);
  if (saved) return { question, answer: saved.answer, origin: 'profile', needsReview: true, field: 'saved_answer' };
  if (field) return { question, answer: profileAnswer(field, profile), origin: 'profile', needsReview: true, field };
  return null;
}
