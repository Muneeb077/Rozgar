// @vitest-environment jsdom
/**
 * M3-3 renderer: the Content screen (pool browser, edit / lock / add / remove, imports with
 * validation and untrusted badges) and the Profile form (validation mirroring the contracts, patch of
 * changed fields only, issue mapping, letterMotivation counter, unsaved-changes guard), through the
 * real shell with a fake bridge. Plus the pure view models. Keyboard and axe (labels, roles) checks.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../../../src/renderer/src/App';
import { defaultProfile, type ContentItem, type ImportResult, type Profile } from '../../../src/shared/contracts';
import { formatIpcErrorMessage } from '../../../src/shared/contracts/ipc-channels';
import * as contentModel from '../../../src/renderer/src/screens/content/model';
import * as profileModel from '../../../src/renderer/src/screens/profile/model';
import { portfolioUrlError, GITHUB_USER_RE } from '../../../src/renderer/src/screens/content/ImportPanel';
import { baseHandlers, expectNoAxeViolations, installBridge, type Handlers } from './helpers';

const item = (over: Partial<ContentItem> & Pick<ContentItem, 'id'>): ContentItem => ({
  parentId: null,
  section: 'experience',
  text: '',
  fields: {},
  source: { kind: 'tex', ref: 'master.tex:10' },
  locked: false, pinned: false,
  order: 0,
  ...over,
});

const POOL: ContentItem[] = [
  item({ id: 'exp-acme', fields: { title: 'Developer', org: 'Acme', location: 'Toronto, ON', startDate: 'Jan 2024', endDate: 'Present' } }),
  item({ id: 'exp-acme.b1', parentId: 'exp-acme', text: 'Built **48** tests in C++', order: 0 }),
  item({ id: 'exp-acme.b2', parentId: 'exp-acme', text: 'Shipped the CI pipeline', order: 1, locked: true, pinned: false }),
  item({ id: 'proj-x', section: 'project', fields: { title: 'Chess Arena' } }),
  item({
    id: 'gh-me-tool',
    section: 'project',
    order: 1,
    text: '<img src=x onerror=alert(1)> README text',
    fields: { title: 'tool', url: 'https://github.com/me/tool' },
    source: { kind: 'github', ref: 'me/tool' },
  }),
  item({ id: 'skills-backend', section: 'skills', text: 'Node.js, Express', fields: { title: 'Backend' } }),
];

const RESULT: ImportResult = { added: 3, updated: 1, skipped: 2, warnings: ['repo x skipped: <b>no README</b>'] };

function contentHandlers(pool: ContentItem[] = POOL): Handlers & { pool: ContentItem[] } {
  const state = { pool: [...pool] };
  return {
    get pool() {
      return state.pool;
    },
    'content.list': () => state.pool,
    'content.update': (patch) => {
      const cur = state.pool.find((i) => i.id === patch.id)!;
      const next = { ...cur, ...patch };
      state.pool = state.pool.map((i) => (i.id === next.id ? next : i));
      return next;
    },
    'content.create': (input) => {
      const created = item({ id: `manual-${state.pool.length}`, parentId: input.parentId ?? null, section: input.section, text: input.text ?? '', fields: input.fields ?? {}, source: { kind: 'manual', ref: 'user' } });
      state.pool = [...state.pool, created];
      return created;
    },
    'content.remove': ({ id }) => {
      state.pool = state.pool.filter((i) => i.id !== id && i.parentId !== id);
      return { ok: true };
    },
    'content.importTex': () => null,
    'ingest.github': () => RESULT,
    'ingest.portfolio': () => RESULT,
    'ingest.textFile': () => null,
  };
}

const renderAt = (id: 'content' | 'profile', handlers: Handlers) => {
  const bridge = installBridge({ ...baseHandlers(), ...handlers });
  render(<App initial={{ id }} />);
  return bridge;
};

describe('content model', () => {
  it('groups headings with their bullets per tab, filters by source and text', () => {
    const exp = contentModel.entriesFor(POOL, 'experience');
    expect(exp.map((e) => [e.item.id, e.bullets.map((b) => b.id)])).toEqual([['exp-acme', ['exp-acme.b1', 'exp-acme.b2']]]);
    expect(contentModel.entriesFor(POOL, 'project', 'github').map((e) => e.item.id)).toEqual(['gh-me-tool']);
    expect(contentModel.entriesFor(POOL, 'experience', 'all', 'pipeline').map((e) => e.item.id)).toEqual(['exp-acme']);
    expect(contentModel.tabCounts(POOL)).toMatchObject({ experience: 1, project: 2, skills: 1, summary: 0 });
    expect(contentModel.bestTabFor(POOL, 'github')).toBe('project');
  });

  it('bold segments, labels, date ranges', () => {
    expect(contentModel.boldSegments('a **b** c')).toEqual([
      { text: 'a ', bold: false },
      { text: 'b', bold: true },
      { text: ' c', bold: false },
    ]);
    expect(contentModel.itemLabel(POOL[0]!)).toBe('Developer, Acme');
    expect(contentModel.dateRange({ startDate: 'Jan 2024', endDate: 'Present' })).toBe('Jan 2024 – Present');
  });

  it('validation mirrors the contract limits and keeps hidden fields', () => {
    const specs = contentModel.fieldsFor('experience', false);
    const draft = { ...contentModel.draftOf(null), title: 'x'.repeat(301) };
    expect(contentModel.validateDraft(draft, specs)).toEqual({ title: 'Role can be at most 300 characters.' });
    expect(contentModel.validateDraft(contentModel.draftOf(null), contentModel.BULLET_FIELDS)).toEqual({ text: 'Write something in bullet before saving.' });
    const skills = contentModel.fieldsFor('skills', false);
    const v = contentModel.draftToValues({ ...contentModel.draftOf(null), title: ' Cloud ', text: 'AWS' }, skills, { url: 'https://keep.example' });
    expect(v).toEqual({ text: 'AWS', fields: { title: 'Cloud', url: 'https://keep.example' } });
    expect(contentModel.issueKey('fields.title')).toBe('title');
    expect(contentModel.issueKey('source')).toBeNull();
  });

  it('import input checks match the contract', () => {
    expect(GITHUB_USER_RE.test('octocat')).toBe(true);
    expect(GITHUB_USER_RE.test('-bad')).toBe(false);
    expect(GITHUB_USER_RE.test('a--b')).toBe(false);
    expect(portfolioUrlError('http://x.example')).toBe('The address must start with https://');
    expect(portfolioUrlError('nope')).toBe('Enter a full address, starting with https://');
    expect(portfolioUrlError('https://x.example/')).toBeNull();
  });
});

describe('content screen', () => {
  it('shows entries with source, untrusted and locked badges; imported text stays text', async () => {
    renderAt('content', contentHandlers());
    const entry = await screen.findByTestId('entry-exp-acme');
    expect(within(entry).getByRole('heading', { level: 4 }).textContent).toBe('Developer');
    expect(entry.textContent).toContain('Acme, Toronto, ON');
    expect(within(screen.getByTestId('bullet-exp-acme.b1')).getByText('48').tagName).toBe('STRONG');
    expect(within(screen.getByTestId('bullet-exp-acme.b2')).getByText('Locked')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /^Projects/ }));
    const gh = await screen.findByTestId('entry-gh-me-tool');
    expect(within(gh).getByText('Untrusted source')).toBeTruthy();
    expect(within(gh).getByText('GitHub')).toBeTruthy();
    expect(gh.querySelector('img')).toBeNull();
    expect(gh.textContent).toContain('<img src=x onerror=alert(1)> README text');
    expect(within(screen.getByTestId('entry-proj-x')).queryByText('Untrusted source')).toBeNull();
    await expectNoAxeViolations();
  });

  it('edits a bullet (Escape cancels, focus returns), saves through content.update, locks it', async () => {
    const h = contentHandlers();
    const b = renderAt('content', h);
    const bullet = await screen.findByTestId('bullet-exp-acme.b1');
    const edit = within(bullet).getByRole('button', { name: 'Edit bullet: Built 48 tests in C++' });
    fireEvent.click(edit);
    const area = within(bullet).getByLabelText('Bullet');
    await waitFor(() => expect(document.activeElement).toBe(area));
    fireEvent.keyDown(area, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(within(screen.getByTestId('bullet-exp-acme.b1')).getByRole('button', { name: /^Edit bullet/ })));

    fireEvent.click(within(screen.getByTestId('bullet-exp-acme.b1')).getByRole('button', { name: /^Edit bullet/ }));
    fireEvent.change(screen.getByLabelText('Bullet'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Write something in bullet before saving.')).toBeTruthy();
    expect(screen.getByLabelText('Bullet').getAttribute('aria-invalid')).toBe('true');
    expect(b.callsOf('content.update')).toEqual([]);
    fireEvent.change(screen.getByLabelText('Bullet'), { target: { value: 'Built 50 tests' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(b.callsOf('content.update')).toEqual([{ id: 'exp-acme.b1', text: 'Built 50 tests', fields: {} }]));
    expect(await screen.findByText('Built 50 tests')).toBeTruthy();

    fireEvent.click(within(screen.getByTestId('bullet-exp-acme.b1')).getByRole('button', { name: 'Lock bullet: Built 50 tests' }));
    await waitFor(() => expect(b.callsOf('content.update').at(-1)).toEqual({ id: 'exp-acme.b1', locked: true }));
    expect(await within(screen.getByTestId('bullet-exp-acme.b1')).findByText('Locked')).toBeTruthy();
  });

  it('"Always include" pins a whole entry (not a bullet) through content.update and shows a badge', async () => {
    const b = renderAt('content', contentHandlers());
    const entry = await screen.findByTestId('entry-exp-acme');
    expect(within(screen.getByTestId('bullet-exp-acme.b1')).queryByRole('button', { name: /Always include/ })).toBeNull();
    const pin = within(entry).getAllByRole('button', { name: /^Always include / })[0]!;
    expect(pin.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(pin);
    await waitFor(() => expect(b.callsOf('content.update').at(-1)).toEqual({ id: 'exp-acme', pinned: true }));
    expect(await within(entry).findByText('Always included', { selector: '.badge, .badge *' })).toBeTruthy();
  });

  it('an unsaved edit blocks navigation and a second editor', async () => {
    renderAt('content', contentHandlers());
    const bullet = await screen.findByTestId('bullet-exp-acme.b1');
    fireEvent.click(within(bullet).getByRole('button', { name: /^Edit bullet/ }));
    fireEvent.change(screen.getByLabelText('Bullet'), { target: { value: 'changed' } });
    fireEvent.click(within(screen.getByTestId('bullet-exp-acme.b2')).getByRole('button', { name: /^Edit bullet/ }));
    expect(await screen.findByText('Save or cancel the item you are editing first.')).toBeTruthy();
    expect(screen.getAllByTestId('item-editor')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(await screen.findByText('The item you are editing has changes that are not saved yet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stay on this screen', hidden: true }));
    expect(screen.getByLabelText<HTMLTextAreaElement>('Bullet').value).toBe('changed');
  });

  it('adds a skill group and a bullet; removes with a confirmation', async () => {
    const b = renderAt('content', contentHandlers());
    await screen.findByTestId('entry-exp-acme');
    fireEvent.click(screen.getByRole('button', { name: 'Add bullet to Developer, Acme' }));
    fireEvent.change(screen.getByLabelText('Bullet'), { target: { value: 'New bullet' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(b.callsOf('content.create')).toEqual([{ section: 'experience', parentId: 'exp-acme', text: 'New bullet', fields: {}, locked: false }]));

    fireEvent.click(screen.getByRole('tab', { name: /^Skills/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add skill group' }));
    fireEvent.change(screen.getByLabelText('Group name'), { target: { value: 'Cloud' } });
    fireEvent.change(screen.getByLabelText('Skills'), { target: { value: 'AWS' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(b.callsOf('content.create').at(-1)).toEqual({ section: 'skills', parentId: null, text: 'AWS', fields: { title: 'Cloud' }, locked: false }));

    fireEvent.click(await screen.findByRole('button', { name: 'Remove Backend' }));
    expect(await screen.findByText('It comes back the next time you import your master resume.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove', hidden: true }));
    await waitFor(() => expect(b.callsOf('content.remove')).toEqual([{ id: 'skills-backend' }]));
    await waitFor(() => expect(screen.queryByTestId('entry-skills-backend')).toBeNull());
  });

  it('imports: validation before any call, results with warnings as text, show these items', async () => {
    const b = renderAt('content', contentHandlers());
    const supp = await screen.findByTestId('supplementary');
    fireEvent.change(within(supp).getByLabelText('GitHub username'), { target: { value: 'bad name' } });
    fireEvent.click(within(supp).getByRole('button', { name: 'Import from GitHub' }));
    expect(await within(supp).findByText(/A GitHub username has letters/)).toBeTruthy();
    expect(within(supp).getByLabelText('GitHub username').getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(within(supp).getByLabelText('Portfolio address'), { target: { value: 'http://me.example' } });
    fireEvent.click(within(supp).getByRole('button', { name: 'Import portfolio' }));
    expect(await within(supp).findByText('The address must start with https://')).toBeTruthy();
    expect(b.callsOf('ingest.github')).toEqual([]);
    expect(b.callsOf('ingest.portfolio')).toEqual([]);

    fireEvent.change(within(supp).getByLabelText('GitHub username'), { target: { value: 'me' } });
    fireEvent.click(within(supp).getByRole('button', { name: 'Import from GitHub' }));
    const result = await screen.findByTestId('ingest-result');
    expect(b.callsOf('ingest.github')).toEqual([{ user: 'me' }]);
    expect(result.textContent).toContain('GitHub user me: 3 added, 1 updated, 2 kept as they were.');
    expect(result.querySelector('b')).toBeNull();
    expect(result.textContent).toContain('<b>no README</b>');
    fireEvent.click(within(result).getByRole('button', { name: 'Show these items' }));
    expect(screen.getByLabelText<HTMLSelectElement>('Source').value).toBe('github');
    expect(screen.getByRole('tab', { name: /^Projects/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByTestId('entry-proj-x')).toBeNull();

    // A cancelled dialog does nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Import master resume again…' }));
    await waitFor(() => expect(b.callsOf('content.importTex')).toHaveLength(1));
    expect(screen.queryByTestId('tex-result')).toBeNull();
  });

  it('an import error shows main’s message', async () => {
    renderAt('content', {
      ...contentHandlers(),
      'ingest.github': () => {
        throw new Error(formatIpcErrorMessage({ code: 'FAILED', message: 'GitHub rate limit reached; try again in an hour' }));
      },
    });
    const supp = await screen.findByTestId('supplementary');
    fireEvent.change(within(supp).getByLabelText('GitHub username'), { target: { value: 'me' } });
    fireEvent.click(within(supp).getByRole('button', { name: 'Import from GitHub' }));
    expect(await screen.findByText('GitHub was not imported. GitHub rate limit reached; try again in an hour')).toBeTruthy();
  });

  it('empty pool invites the import', async () => {
    renderAt('content', contentHandlers([]));
    expect(await screen.findByText('Your content pool is empty.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Import master resume…' })).toBeTruthy();
    await expectNoAxeViolations();
  });
});

describe('profile model', () => {
  it('round-trips a profile and builds a patch of changed fields only', () => {
    const p = defaultProfile();
    const d = profileModel.toDraft(p);
    expect(profileModel.fromDraft(d)).toEqual(p);
    const next = profileModel.fromDraft({ ...d, firstName: 'Ana', salaryOn: true, salaryMin: '80000', salaryMax: '' });
    expect(profileModel.patchFor(p, next)).toEqual({
      contact: { ...p.contact, firstName: 'Ana' },
      salary: { min: 80000, max: 80000, currency: 'CAD', period: 'year' },
    });
  });

  it('validation mirrors ProfileSchema', () => {
    const d = profileModel.toDraft(defaultProfile());
    expect(profileModel.validate(d)).toEqual({});
    const bad = profileModel.validate({
      ...d,
      email: 'x@',
      github: 'http://github.com/me',
      otherLinks: ['notaurl'],
      salaryOn: true,
      salaryMin: '100',
      salaryMax: '50',
      relocationLocations: 'x'.repeat(101),
      savedAnswers: [{ key: 1, question: ' ', answer: 'a' }],
      letterMotivation: 'x'.repeat(1501),
    });
    expect(bad).toEqual({
      email: 'Enter an email address like name@example.com.',
      github: 'The address must start with https://',
      'otherLinks.0': 'Enter a full address, starting with https://',
      salaryMax: 'The maximum must be at least the minimum.',
      relocationLocations: 'Each place can be at most 100 characters.',
      'savedAnswers.0.question': 'Write the question this answer is for.',
      letterMotivation: 'Your motivation can be at most 1,500 characters.',
    });
    expect(profileModel.validate({ ...d, salaryOn: true, salaryMin: '1.5', salaryMax: '' })).toEqual({ salaryMin: 'Use whole dollars, digits only.' });
    expect(profileModel.issueKey('contact.email')).toBe('email');
    expect(profileModel.issueKey('links.other.3')).toBe('otherLinks.3');
    expect(profileModel.issueKey('savedAnswers.0.question')).toBe('savedAnswers.0.question');
  });
});

describe('profile screen', () => {
  const profileHandlers = (initial: Profile = defaultProfile()) => {
    const state = { profile: initial };
    return {
      'profile.get': () => state.profile,
      'profile.set': (patch) => {
        state.profile = { ...state.profile, ...patch } as Profile;
        return state.profile;
      },
    } satisfies Handlers;
  };

  it('defaults self-ID to prefer not to say; sensitive sections say encrypted and never sent to the AI', async () => {
    renderAt('profile', profileHandlers());
    const selfId = await screen.findByTestId('profile-selfid');
    for (const label of ['Gender', 'Indigenous identity', 'Member of a visible minority', 'Person with a disability', 'Veteran']) {
      expect(within(selfId).getByLabelText<HTMLSelectElement>(label).value).toBe('prefer_not');
    }
    expect(within(selfId).getByText('Encrypted, never sent to the AI')).toBeTruthy();
    expect(within(screen.getByTestId('profile-work')).getByText('Encrypted, never sent to the AI')).toBeTruthy();
    expect(screen.getByTestId('profile-motivation').textContent).toContain('never sent to the AI');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save profile' }).disabled).toBe(true);
    await expectNoAxeViolations();
  });

  it('validates before saving, focuses the first error, then saves only changed fields', async () => {
    const b = renderAt('profile', profileHandlers());
    fireEvent.change(await screen.findByLabelText('First name'), { target: { value: 'Ana' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ana@' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('Enter an email address like name@example.com.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Email')));
    expect(within(screen.getByTestId('save-bar')).getByRole('alert').textContent).toContain('One field needs a fix before you can save.');
    expect(b.callsOf('profile.set')).toEqual([]);

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ana@example.com' } });
    expect(screen.queryByText('Enter an email address like name@example.com.')).toBeNull();
    fireEvent.change(screen.getByLabelText('Willing to relocate?'), { target: { value: 'yes' } });
    fireEvent.change(screen.getByLabelText('Places you would move to'), { target: { value: 'Halifax, NS\n\n  Calgary, AB ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add a saved answer' }));
    fireEvent.change(screen.getByLabelText('Question 1'), { target: { value: 'Why us?' } });
    fireEvent.change(screen.getByLabelText('Answer 1'), { target: { value: 'Because.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(b.callsOf('profile.set')).toHaveLength(1));
    expect(b.callsOf('profile.set')[0]).toEqual({
      contact: { firstName: 'Ana', lastName: '', email: 'ana@example.com', phone: '', city: '', province: null },
      relocation: { willing: true, locations: ['Halifax, NS', 'Calgary, AB'] },
      savedAnswers: [{ question: 'Why us?', answer: 'Because.' }],
    });
    expect(await screen.findByText('All changes saved.')).toBeTruthy();
  });

  it('maps INVALID_INPUT issues from main to fields', async () => {
    renderAt('profile', {
      ...profileHandlers(),
      'profile.set': () => {
        throw new Error(formatIpcErrorMessage({ code: 'INVALID_INPUT', message: 'bad', issues: [{ path: 'links.github', message: 'must be a public https URL' }] }));
      },
    });
    fireEvent.change(await screen.findByLabelText('GitHub'), { target: { value: 'https://localhost/me' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('must be a public https URL')).toBeTruthy();
    expect(screen.getByLabelText('GitHub').getAttribute('aria-invalid')).toBe('true');
  });

  it('letter motivation: 1500-character limit with a live counter', async () => {
    renderAt('profile', profileHandlers());
    const area = await screen.findByLabelText<HTMLTextAreaElement>('Cover letter motivation');
    expect(area.maxLength).toBe(1500);
    expect(screen.getByText('0 / 1500 characters')).toBeTruthy();
    fireEvent.change(area, { target: { value: 'x'.repeat(1450) } });
    const counter = screen.getByText('1450 / 1500 characters');
    expect(counter.getAttribute('aria-live')).toBe('polite');
    expect(area.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.getElementById(area.getAttribute('aria-describedby')!)!.textContent).toContain('word for word');
  });

  it('salary fields appear on opt-in; discard restores; unsaved changes guard navigation', async () => {
    renderAt('profile', profileHandlers());
    fireEvent.click(await screen.findByLabelText('Fill in a salary expectation when a form asks'));
    fireEvent.change(screen.getByLabelText('Minimum (CAD)'), { target: { value: '70000' } });
    expect(screen.getByText('You have changes that are not saved.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Applications' }));
    expect(await screen.findByText('Your profile has changes that are not saved yet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stay on this screen', hidden: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(screen.queryByLabelText('Minimum (CAD)')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Applications' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Applications' })).toBeTruthy();
  });
});
