import { describe, expect, it } from 'vitest';
import type { Level, RoleFamily } from '../../../src/shared/contracts';
import { classifyRoleFamily, inferLevel } from '../../../src/main/pipeline/classify';

const levels: Array<[string, Level]> = [
  ['Co-op/Intern, Software Development - Winter 2027', 'intern'],
  ['Security Intern, Threat Operations - Winter 2027', 'intern'],
  ['Software Engineering Internship (Summer 2027)', 'intern'],
  ['Stagiaire en développement logiciel', 'intern'],
  ['New Grad Software Engineer', 'new_grad'],
  ['Software Engineer, Early Career', 'new_grad'],
  ['Entry Level Sales Associate', 'new_grad'],
  ['Junior Software Developer', 'junior'],
  ['Canada- Jr Software Engineer (SRE)', 'junior'],
  ['Software Engineer I', 'junior'],
  ['Business Development Associate, Field Service', 'junior'],
  ['Intermediate Software Engineer', 'mid'],
  ['Int Database Reliability Engineer (DBRE)', 'mid'],
  ['Software Engineer II', 'mid'],
  ['Senior Backend Developer - Identity and Access Management (IAM)', 'senior'],
  ['Sr. Fraud Analyst', 'senior'],
  ['Staff Security Engineer', 'senior'],
  ['(Canada) Principal ML System Engineer', 'senior'],
  ['Lead, Software Development, DevOps', 'senior'],
  ['Head of Domain, Product & Engineering', 'senior'],
  ['Director, Software Engineering', 'senior'],
  ['VP Customer Experience', 'senior'],
  ['Senior Associate, Business Lending', 'senior'],
  ['Associate Creative Director, Art Director', 'senior'],
  ['Software Engineer III', 'senior'],
  ['Développeur(se) logiciel principal(e)', 'senior'],
  ['Lead Generation Specialist', 'unknown'],
  ['Member of Technical Staff, Modeling', 'unknown'],
  ['Senior Member of Technical Staff, Synthetic Data', 'senior'],
  ['Software Engineer', 'unknown'],
  ['Account Executive', 'unknown'],
  ['International Sales Manager', 'unknown'],
  ['', 'unknown'],
];

const families: Array<[string, RoleFamily, string?]> = [
  ['Junior Software Developer', 'tech'],
  ['Machine Learning Engineer', 'tech'],
  ['Site Reliability Engineer', 'tech'],
  ['Data Scientist, Sales', 'tech'],
  ['Senior Technical Writer, Support Documentation', 'tech'],
  ['Staff Product Manager, Connectivity Platform', 'tech'],
  ['Systems Administrator', 'tech'],
  ['IT Support Specialist', 'tech'],
  ['Forward Deployed Engineer, Sovereign AI', 'tech'],
  ['Senior Workplace Technology Engineer – Toronto', 'tech'],
  ['Développeur(se) logiciel principal(e)', 'tech'],
  ['Account Executive, Enterprise Sales', 'sales'],
  ['Account Manager, Ada Accelerate', 'sales'],
  ['Enterprise Sales Development Representative', 'sales'],
  ['Business Development Associate, Field Service', 'sales'],
  ['Presales Consultant', 'sales'],
  ['Customer Success Manager', 'sales'],
  ['Practice Growth Specialist', 'sales'],
  ['Représentant(e) des ventes – Montréal', 'sales'],
  ['Senior Lead, Partnerships (Acquisition)', 'sales'],
  ['Administrative Assistant', 'admin'],
  ['Executive Assistant to the CEO', 'admin'],
  ['Office Manager', 'admin'],
  ['Receptionist', 'admin'],
  ['Data Entry Clerk', 'admin'],
  ["Agent(e), Opérations de l'expérience client – Télétravail (CDD)", 'admin'],
  ['Adjointe administrative', 'admin'],
  ['General Accountant', 'business_other'],
  ['Director, Commercial FP&A', 'business_other'],
  ['Legal Counsel', 'business_other'],
  ['Manager, Treasury Cash & Settlements', 'business_other'],
  ['Lead, Learning & Employee Experience', 'business_other'],
  ['Talent Community', 'tech', 'Engineering'],
  ['Talent Community', 'sales', 'Sales'],
  ['Talent Community', 'business_other', 'Finance'],
];

describe('inferLevel', () => {
  it.each(levels)('%s -> %s', (title, level) => expect(inferLevel(title)).toBe(level));
});

describe('classifyRoleFamily', () => {
  it.each(families)('%s -> %s (dept %s)', (title, family, dept) => expect(classifyRoleFamily(title, dept)).toBe(family));
});
