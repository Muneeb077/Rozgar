/**
 * Fixer M2-F (round 3), B2-F06: letters outside Latin / Latin-1 / Latin Extended-A fail closed:
 * a question with one goes to the Profile / the user (never the AI), a letter sentence with one the
 * pool does not use is dropped. Accented Latin text keeps working.
 */
import { describe, expect, it } from 'vitest';
import { classifyQuestion } from '../../../src/main/tailoring';
import { foreignLetters } from '../../../src/main/tailoring/text';
import { wholePoolChecker } from '../../helpers/prose-check';

const mk = (poolText: string) => wholePoolChecker({ poolText, jobText: 'Company: Northwind Robotics', jobTitle: 'Software Developer', companyName: 'Northwind Robotics' });

describe('B2-F06: foreign letters', () => {
  it('detects letters past U+017F after NFKC, not accented Latin', () => {
    expect(foreignLetters('sɑlary ꜱalary ꮃoman')).toEqual(['ɑ', 'ꜱ', 'ꮃ']);
    expect(foreignLetters('Métis, café, Łódź, ﬁle')).toEqual([]); // ﬁ is NFKC "fi"
  });

  it.each(['What is your favourite ꮃeb framework?', 'Describe a project you are proud of (日本語 OK).'])('question with a foreign letter is not sent to the AI: "%s"', (q) => {
    expect(classifyQuestion(q)).toBe('legal_other');
  });

  it('an ordinary question stays open', () => {
    expect(classifyQuestion('Describe a project you are proud of.')).toBeNull();
  });

  // Round 4 (default-deny): a non-English question matches no allow-listed open-ended kind, so it is
  // left for the user (was: "stays open"). Accented letters are still not foreign letters.
  it('round 4: an accented French question is manual, not the AI', () => {
    expect(classifyQuestion('Quel est votre projet préféré ?')).toBe('manual');
  });

  it('a letter sentence with a foreign letter is dropped unless the pool uses that letter', () => {
    expect(mk('Built the billing dashboard.').sentence('I built the billing dashbοard.')).not.toBeNull(); // Greek ο
    expect(mk('Built the billing dashboard.').sentence('I built the billing ꮃashboard.')).not.toBeNull();
    expect(mk('Built the billing dashboard for Đạt.').sentence('I built the billing dashboard for Đạt.')).toBeNull();
  });
});
