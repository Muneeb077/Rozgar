import type { Level, RoleFamily } from '../../shared/contracts';
import { foldWords, hasAnyPhrase } from './text';

/**
 * Keyword rules for level and role family (R1). Titles are folded (`Développeur Sr.` ->
 * `developpeur sr`) and matched on word boundaries, so `Intern` never matches `International`.
 */

const INTERN = [
  'intern', 'interns', 'internship', 'co op', 'coop', 'co operative', 'stagiaire', 'stage', 'summer student',
  'student', 'etudiant', 'etudiante', 'work term', 'apprentice', 'apprenticeship',
];
const NEW_GRAD = [
  'new grad', 'new graduate', 'recent graduate', 'graduate', 'grad', 'entry level', 'early career',
  'university grad', 'campus', 'finissant', 'finissante', 'nouveau diplome', 'nouvelle diplomee',
];
const SENIOR = [
  'senior', 'sr', 'snr', 'staff', 'principal', 'lead', 'team lead', 'tech lead', 'head', 'head of', 'director',
  'directeur', 'directrice', 'vp', 'svp', 'evp', 'vice president', 'chief', 'cto', 'cfo', 'ceo', 'coo', 'cio',
  'ciso', 'architect', 'distinguished', 'fellow', 'iii', 'iv', 'v', 'level 3', 'level 4', 'l5', 'l6', 'l7',
  'principale', 'principal e', 'chef', 'engineering manager', 'senior manager', 'general manager',
];
/** Phrases where `lead` is not a seniority: `Lead Generation Specialist`. */
const NOT_SENIOR = ['lead generation', 'leads generation', 'lead gen', 'chef de cuisine', 'member of technical staff', 'technical staff'];

function stripPhrases(words: string, phrases: readonly string[]): string {
  let out = ` ${words} `;
  for (const p of phrases) out = out.split(` ${p} `).join(' ');
  return out.trim();
}
const MID = ['intermediate', 'int', 'mid', 'mid level', 'midlevel', 'ii', '2', 'level 2', 'intermediaire'];
const JUNIOR = ['junior', 'jr', 'jnr', 'associate', 'i', '1', 'level 1', 'entry', 'debutant'];

export function inferLevel(title: string): Level {
  const w = foldWords(title);
  if (w === '') return 'unknown';
  // `Senior Associate` is senior, `Junior` beats nothing else; interns and new grads win over everything.
  if (hasAnyPhrase(w, INTERN)) return 'intern';
  if (hasAnyPhrase(w, NEW_GRAD)) return 'new_grad';
  if (hasAnyPhrase(w, ['junior', 'jr', 'jnr'])) return 'junior';
  if (hasAnyPhrase(stripPhrases(w, NOT_SENIOR), SENIOR)) return 'senior';
  if (hasAnyPhrase(w, MID)) return 'mid';
  if (hasAnyPhrase(w, JUNIOR)) return 'junior';
  return 'unknown';
}

/** Checked first: tech titles that contain sales/admin words. */
const TECH_OVERRIDES = [
  'system administrator', 'systems administrator', 'sysadmin', 'database administrator', 'network administrator',
  'it administrator', 'cloud administrator', 'salesforce developer', 'salesforce engineer', 'salesforce administrator',
  'technical account manager', 'marketing automation developer', 'sales engineering manager',
];
const SALES = [
  'sales', 'salesperson', 'account executive', 'ae', 'account manager', 'account director', 'key account',
  'business development', 'bdr', 'sdr', 'bdm', 'sales development', 'inside sales', 'territory manager',
  'customer success', 'csm', 'partnerships', 'partnership', 'partner manager', 'channel manager',
  'revenue operations', 'revenue enablement', 'revops',
  'presales', 'pre sales', 'sales engineer', 'solutions consultant', 'solution consultant',
  'relationship manager', 'client partner', 'growth specialist', 'practice growth', 'vente', 'ventes', 'vendeur',
  'vendeuse', 'representant', 'representante', 'developpement des affaires', 'conseiller aux ventes',
  'broker', 'mortgage broker', 'mortgage specialist', 'leasing consultant', 'lead generation',
];
const TECH = [
  'engineer', 'engineers', 'engineering', 'developer', 'developers', 'software', 'programmer', 'programming',
  'devops', 'devsecops', 'sre', 'site reliability', 'dbre', 'data scientist', 'data science', 'data engineer',
  'data analyst', 'data analytics', 'analytics engineer', 'machine learning', 'ml', 'ai', 'llm', 'deep learning',
  'research scientist', 'computer vision', 'nlp', 'qa', 'quality assurance', 'test automation', 'sdet', 'tester',
  'security', 'cybersecurity', 'cyber', 'infosec', 'it', 'helpdesk', 'help desk', 'desktop support',
  'technical support', 'tech support', 'network', 'cloud', 'infrastructure', 'architect', 'full stack',
  'fullstack', 'frontend', 'front end', 'backend', 'back end', 'mobile', 'ios', 'android', 'web', 'firmware',
  'embedded', 'hardware', 'electrical', 'mechanical', 'technical writer', 'technologist', 'technology',
  'product manager', 'product owner', 'technical program manager', 'scrum master', 'ux', 'ui', 'product designer',
  'interaction designer', 'designer ux', 'game', 'blockchain', 'data platform', 'database', 'dba', 'bi developer',
  'business intelligence', 'erp', 'sap', 'salesforce', 'solutions architect', 'member of technical staff',
  'technical staff', 'forward deployed', 'developpeur', 'developpeuse', 'ingenieur', 'ingenieure',
  'informatique', 'logiciel', 'programmeur', 'analyste programmeur', 'technicien informatique', 'workplace technology',
];
const ADMIN = [
  'administrative', 'administrator', 'admin', 'administration', 'administratif', 'administrative assistant',
  'executive assistant', 'office manager', 'office administrator', 'office coordinator', 'office assistant',
  'receptionist', 'reception', 'front desk', 'secretary', 'clerk', 'clerical', 'data entry', 'coordinator',
  'scheduler', 'scheduling', 'assistant', 'personal assistant', 'records', 'filing', 'customer service',
  'client service', 'client services', 'customer support', 'support agent', 'support representative',
  'call centre', 'call center', 'contact centre', 'contact center', 'adjointe administrative', 'adjoint administratif',
  'secretaire', 'commis', 'receptionniste', 'agent de service', 'service a la clientele', 'experience client',
  'bookkeeper', 'payroll administrator', 'operations assistant',
];

/**
 * Classifies by title first; when the title says nothing (`Talent Community`), the department/team is
 * tried; everything else is `business_other` (finance, HR, marketing, legal, operations, ...).
 */
export function classifyRoleFamily(title: string, department?: string | null): RoleFamily {
  // `Data Scientist, Sales`: the role comes before the first comma / dash; the rest names the team.
  const head = title.split(/,|\s[-\u2013\u2014|:]\s/)[0] ?? '';
  const fromHead = classifyWords(foldWords(head));
  if (fromHead) return fromHead;
  const fromTitle = classifyWords(foldWords(title));
  if (fromTitle) return fromTitle;
  if (department) {
    const fromDept = classifyWords(foldWords(department));
    if (fromDept) return fromDept;
  }
  return 'business_other';
}

function classifyWords(w: string): RoleFamily | null {
  if (w === '') return null;
  if (hasAnyPhrase(w, TECH_OVERRIDES)) return 'tech';
  if (hasAnyPhrase(w, SALES)) return 'sales';
  if (hasAnyPhrase(w, TECH)) return 'tech';
  if (hasAnyPhrase(w, ADMIN)) return 'admin';
  return null;
}
