import { describe, expect, it } from 'vitest';
import { detectLanguage } from '../../../src/main/pipeline/language';
import { htmlToText } from '../../../src/main/pipeline/html';
import { fixtureJson } from './helpers';

const EN =
  'We are looking for a software developer to join our team. You will work with our customers and help build the platform that powers payments across Canada. The ideal candidate has strong experience with TypeScript and a passion for quality.';
const FR =
  "Nous sommes à la recherche d'un développeur logiciel pour joindre notre équipe. Vous serez responsable de la conception et du développement de nos services. Le candidat idéal possède une excellente maîtrise du français et de l'anglais.";

interface AshbyJob {
  title: string;
  descriptionHtml: string;
}
const wealthsimple = (fixtureJson('recorded/ashby-wealthsimple.json') as { jobs: AshbyJob[] }).jobs;
const byTitle = (prefix: string) => {
  const j = wealthsimple.find((x) => x.title.startsWith(prefix));
  if (!j) throw new Error(`fixture missing ${prefix}`);
  return { title: j.title, text: htmlToText(j.descriptionHtml) };
};

describe('detectLanguage', () => {
  it('detects English', () => {
    expect(detectLanguage('Software Developer', EN)).toBe('en');
  });
  it('detects French', () => {
    expect(detectLanguage('Développeur logiciel', FR)).toBe('fr');
  });
  it('bilingual posting with an English section counts as en (EN first)', () => {
    expect(detectLanguage('Software Developer / Développeur logiciel', `${EN}\n\n${FR}`)).toBe('en');
  });
  it('bilingual posting with an English section counts as en (FR first)', () => {
    expect(detectLanguage('Développeur logiciel / Software Developer', `${FR}\n\n---\n\n${EN}`)).toBe('en');
  });
  it('French posting with a short English company boilerplate is fr', () => {
    const boilerplate = 'About us: We are a fintech company headquartered in Toronto.';
    expect(detectLanguage('Agent(e) de service', `${boilerplate}\n\n${FR}\n\n${FR}\n\n${FR}`)).toBe('fr');
  });
  it('English posting that requires French ("Bilingual") stays en', () => {
    expect(detectLanguage('Bilingual Customer Success Manager (French/English)', `${EN}\n\nFluency in French and English is required.`)).toBe('en');
  });
  it('short text falls back to the title', () => {
    expect(detectLanguage('Conseiller(ère) aux ventes', '')).toBe('fr');
    expect(detectLanguage('Sales Advisor', 'Join the team in Toronto.')).toBe('en');
  });
  it('no signal -> unknown', () => {
    expect(detectLanguage('QA', '')).toBe('unknown');
    expect(detectLanguage('', '12345 !!!')).toBe('unknown');
  });

  describe('recorded Wealthsimple postings', () => {
    it('French posting with an English intro (remote) is fr', () => {
      const j = byTitle("Agent(e), Opérations de l'expérience client – Télétravail");
      expect(detectLanguage(j.title, j.text)).toBe('fr');
    });
    it('French posting with an English intro (Toronto hybrid) is fr', () => {
      const j = byTitle("Agent(e), Opérations de l'expérience client - Toronto");
      expect(detectLanguage(j.title, j.text)).toBe('fr');
    });
    it('(Bilingual) English posting is en', () => {
      const j = byTitle('(Bilingual) Senior Advisor');
      expect(detectLanguage(j.title, j.text)).toBe('en');
    });
    it('English posting is en', () => {
      const j = byTitle('Manager, Treasury Cash');
      expect(detectLanguage(j.title, j.text)).toBe('en');
    });
  });
});
