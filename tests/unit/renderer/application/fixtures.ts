import type { Application, ContentItem, ContentSection, PreparedApplication } from '../../../../src/shared/contracts';

let order = 0;
export function item(
  id: string,
  section: ContentSection,
  text: string,
  opts: { parentId?: string | null; fields?: ContentItem['fields']; kind?: ContentItem['source']['kind']; order?: number; locked?: boolean; pinned?: boolean } = {},
): ContentItem {
  return {
    id,
    parentId: opts.parentId ?? null,
    section,
    text,
    fields: opts.fields ?? {},
    source: { kind: opts.kind ?? 'tex', ref: `master.tex:${order}` },
    locked: opts.locked ?? false,
    pinned: opts.pinned ?? false,
    order: opts.order ?? order++,
  };
}

/** A small master resume plus one GitHub project. */
export function pool(): ContentItem[] {
  order = 0;
  return [
    item('contact', 'contact', '**Jordan Testperson**'),
    item('sum', 'summary', 'Developer who builds **reliable** web services.'),
    item('edu', 'education', 'BSc Computer Science', { fields: { title: 'BSc Computer Science', org: 'University of Toronto', startDate: '2019', endDate: '2023' } }),
    item('exp-acme', 'experience', '', { fields: { title: 'Software Developer', org: 'Acme Corp', startDate: 'Jan 2024', endDate: 'Present', location: 'Toronto, ON' } }),
    item('exp-acme.b1', 'experience', 'Built a payments API in Node.js serving 2,000 merchants.', { parentId: 'exp-acme', order: 0 }),
    item('exp-acme.b2', 'experience', 'Cut page load time by 40% with React code splitting.', { parentId: 'exp-acme', order: 1 }),
    item('exp-acme.b3', 'experience', 'Mentored two junior developers on testing practice.', { parentId: 'exp-acme', order: 2 }),
    item('exp-beta', 'experience', '', { fields: { title: 'Intern', org: 'Beta Labs', startDate: 'May 2023', endDate: 'Aug 2023' } }),
    item('exp-beta.b1', 'experience', 'Wrote Python scripts to clean survey data.', { parentId: 'exp-beta', order: 0 }),
    item('proj-old', 'project', '', { fields: { title: 'Chess Arena' } }),
    item('proj-old.b1', 'project', 'Real-time chess app with WebSockets.', { parentId: 'proj-old', order: 0 }),
    item('skills-lang', 'skills', 'TypeScript, Python, SQL'),
    item('skills-web', 'skills', 'React, Node.js (Express, Koa), PostgreSQL'),
    item('gh-beacon', 'project', 'Beacon: uptime monitor', { kind: 'github', fields: { title: 'Beacon' } }),
    item('gh-beacon.b1', 'project', 'Uptime monitor written in Go with Prometheus metrics.', { parentId: 'gh-beacon', kind: 'github', order: 0 }),
  ];
}

export function application(over: Partial<Application> = {}): Application {
  return {
    id: 7,
    jobId: 42,
    channel: 'ats_form',
    status: 'prepared',
    preparedAt: '2026-11-17T10:00:00.000Z',
    appliedAt: null,
    trackerRowId: null,
    revision: 1,
    approvedRevision: null,
    ...over,
  };
}

export const LETTER = [
  'Dear Acme Hiring Team,',
  'I am writing to apply for the Backend Developer position at Acme in Toronto, ON.',
  'I built a payments API in Node.js serving 2,000 merchants. I cut page load time by 40% with React code splitting.',
  'I mentored two junior developers on testing practice.',
  'I care about software that people rely on every day.',
  'Thank you for considering my application. I would welcome the chance to discuss how I could contribute to Acme.',
  'Sincerely,\nJordan Testperson',
].join('\n\n');

export function prepared(over: Partial<PreparedApplication> = {}): PreparedApplication {
  return {
    application: application(),
    resume: { jobId: 42, sections: [], skills: [] },
    groundingIssues: [],
    atsReport: { passed: true, pageCount: 1, checks: [] },
    coverLetter: LETTER,
    letterSentences: [],
    answers: [],
    artifacts: [],
    missingSkills: [],
    questions: [],
    ...over,
  };
}
