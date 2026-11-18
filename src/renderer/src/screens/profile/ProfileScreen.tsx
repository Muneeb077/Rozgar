/**
 * Profile screen (SYSTEM_DESIGN §5.1, M3-3): the structured answers the filler uses (contact, links,
 * work authorization, salary, relocation, self-ID), saved screening answers and the user's own cover
 * letter motivation. Sensitive fields are stored encrypted and never sent to the AI (SECURITY §4.5).
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import type { Profile, Province } from '../../../../shared/contracts';
import {
  Badge,
  Button,
  call,
  Checkbox,
  ErrorState,
  Field,
  Icon,
  keysOf,
  PROVINCE_LABELS,
  Screen,
  Select,
  Spinner,
  TextArea,
  TextInput,
  useAction,
  useIpc,
  useNavigationGuard,
  useToast,
} from '../../ui';
import {
  draftSignature,
  fromDraft,
  GENDER_LABELS,
  issueKey,
  LIMITS,
  nextAnswerKey,
  patchFor,
  toDraft,
  TRI_LABELS,
  validate,
  WORK_AUTH_LABELS,
  YES_NO_PREFER_LABELS,
  type ErrorMap,
  type ProfileDraft,
  type TriState,
} from './model';
import './profile.css';

const options = <K extends string>(labels: Record<K, string>) => keysOf(labels).map((value) => ({ value, label: labels[value] }));
const PROVINCE_OPTIONS: { value: Province | ''; label: string }[] = [{ value: '', label: 'Not set' }, ...options(PROVINCE_LABELS)];
const WORK_AUTH_OPTIONS = options(WORK_AUTH_LABELS);
const TRI_OPTIONS = options(TRI_LABELS);
const GENDER_OPTIONS = options(GENDER_LABELS);
const YNP_OPTIONS = options(YES_NO_PREFER_LABELS);
const PERIOD_OPTIONS = [
  { value: 'year' as const, label: 'Per year' },
  { value: 'hour' as const, label: 'Per hour' },
];

function Sensitive() {
  return (
    <Badge tone="teal" icon="lock" title="Stored with an extra layer of encryption. Used only to fill forms; never sent to the AI.">
      Encrypted, never sent to the AI
    </Badge>
  );
}

function Section({ id, title, badge, intro, children }: { id: string; title: string; badge?: ReactNode; intro?: ReactNode; children: ReactNode }) {
  return (
    <section className="card profile-section" aria-labelledby={`${id}-title`} id={id} data-testid={id}>
      <header className="card-head">
        <h3 className="card-title" id={`${id}-title`}>
          {title}
        </h3>
        {badge}
      </header>
      {intro ? <p className="profile-intro">{intro}</p> : null}
      {children}
    </section>
  );
}

export function ProfileScreen() {
  const profile = useIpc(() => call('profile.get'), []);
  if (profile.status === 'loading') {
    return (
      <Screen title="Profile" testId="profile-screen">
        <div className="loading-block">
          <Spinner label="Loading your profile" />
        </div>
      </Screen>
    );
  }
  if (!profile.data) {
    return (
      <Screen title="Profile" testId="profile-screen">
        <ErrorState error={profile.error!} onRetry={profile.reload} title="Your profile did not load" />
      </Screen>
    );
  }
  return <ProfileForm initial={profile.data} />;
}

function ProfileForm({ initial }: { initial: Profile }) {
  const toast = useToast();
  const [saved, setSaved] = useState(initial);
  const [savedSig, setSavedSig] = useState(() => draftSignature(toDraft(initial)));
  const [draft, setDraft] = useState<ProfileDraft>(() => toDraft(initial));
  const [errors, setErrors] = useState<ErrorMap>({});
  const dirty = draftSignature(draft) !== savedSig;
  useNavigationGuard(dirty, 'Your profile has changes that are not saved yet.');

  const set = <K extends keyof ProfileDraft>(key: K, value: ProfileDraft[K]) => {
    setDraft((d) => ({ ...d, [key]: value }));
    clearError(key);
  };
  function clearError(key: string) {
    if (errors[key]) setErrors((m) => Object.fromEntries(Object.entries(m).filter(([k]) => k !== key)));
  }
  const err = (key: string) => errors[key];
  const focusFirstError = () =>
    setTimeout(() => document.querySelector<HTMLElement>('[data-testid="profile-form"] [aria-invalid="true"]')?.focus(), 0);

  const save = useAction(
    async (next: Profile) => {
      const result = await call('profile.set', patchFor(saved, next));
      const nextDraft = toDraft(result);
      setSaved(result);
      setSavedSig(draftSignature(nextDraft));
      setDraft(nextDraft);
      toast({ tone: 'success', message: 'Profile saved.' });
    },
    {
      onError: (e) => {
        if (e.issues.length > 0) {
          const map: ErrorMap = {};
          for (const i of e.issues) map[issueKey(i.path)] = i.message;
          setErrors(map);
          focusFirstError();
        }
        // Field problems are shown on the fields and in the save bar (a toast would cover the bar).
        if (e.issues.length === 0) toast({ tone: 'error', message: `The profile was not saved. ${e.message}` });
      },
    },
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const found = validate(draft);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      focusFirstError();
      return;
    }
    void save.run(fromDraft(draft));
  };
  const discard = () => {
    setDraft(toDraft(saved));
    setErrors({});
  };

  const updateLink = (i: number, v: string) => {
    set(
      'otherLinks',
      draft.otherLinks.map((l, j) => (j === i ? v : l)),
    );
    clearError(`otherLinks.${i}`);
  };
  const updateAnswer = (i: number, part: 'question' | 'answer', v: string) => {
    set(
      'savedAnswers',
      draft.savedAnswers.map((a, j) => (j === i ? { ...a, [part]: v } : a)),
    );
    clearError(`savedAnswers.${i}.${part}`);
  };
  const focusLast = (selector: string) => setTimeout(() => [...document.querySelectorAll<HTMLElement>(selector)].at(-1)?.focus(), 0);

  const errorCount = Object.keys(errors).length;
  const motivationLeft = LIMITS.letterMotivation - draft.letterMotivation.length;

  return (
    <Screen
      title="Profile"
      testId="profile-screen"
      description="What Rozgar fills into application forms for you. It only fills; you review and submit every application yourself."
    >
      <form className="profile-form" onSubmit={submit} noValidate data-testid="profile-form" aria-label="Profile">
        <Section id="profile-contact" title="Contact" intro="Used in forms and in your resume and cover letter header. Your email and phone are removed before anything goes to a cloud AI.">
          <div className="form-grid">
            <TextInput label="First name" autoComplete="given-name" value={draft.firstName} maxLength={LIMITS.name} error={err('firstName')} onChange={(e) => set('firstName', e.target.value)} />
            <TextInput label="Last name" autoComplete="family-name" value={draft.lastName} maxLength={LIMITS.name} error={err('lastName')} onChange={(e) => set('lastName', e.target.value)} />
            <TextInput label="Email" type="email" autoComplete="email" value={draft.email} maxLength={LIMITS.email} error={err('email')} onChange={(e) => set('email', e.target.value)} />
            <TextInput label="Phone" type="tel" autoComplete="tel" value={draft.phone} maxLength={LIMITS.phone} error={err('phone')} onChange={(e) => set('phone', e.target.value)} />
            <TextInput label="City" autoComplete="address-level2" value={draft.city} maxLength={LIMITS.city} error={err('city')} onChange={(e) => set('city', e.target.value)} />
            <Select label="Province or territory" value={draft.province} options={PROVINCE_OPTIONS} error={err('province')} onChange={(v) => set('province', v)} />
          </div>
        </Section>

        <Section id="profile-links" title="Links" intro="Full https:// addresses. Leave a field empty if you do not have one.">
          <div className="form-grid">
            <TextInput label="LinkedIn" type="url" placeholder="https://www.linkedin.com/in/…" value={draft.linkedin} maxLength={LIMITS.url} error={err('linkedin')} onChange={(e) => set('linkedin', e.target.value)} />
            <TextInput label="GitHub" type="url" placeholder="https://github.com/…" value={draft.github} maxLength={LIMITS.url} error={err('github')} onChange={(e) => set('github', e.target.value)} />
            <TextInput label="Portfolio" type="url" placeholder="https://" value={draft.portfolio} maxLength={LIMITS.url} error={err('portfolio')} onChange={(e) => set('portfolio', e.target.value)} />
          </div>
          {draft.otherLinks.length > 0 ? (
            <ul className="row-list" aria-label="Other links">
              {draft.otherLinks.map((l, i) => (
                <li key={i} className="row-item">
                  <TextInput label={`Other link ${i + 1}`} type="url" placeholder="https://" value={l} maxLength={LIMITS.url} error={err(`otherLinks.${i}`)} onChange={(e) => updateLink(i, e.target.value)} />
                  <Button
                    variant="ghost"
                    size="sm"
                    className="row-remove"
                    aria-label={`Remove other link ${i + 1}`}
                    onClick={() => {
                      set(
                        'otherLinks',
                        draft.otherLinks.filter((_, j) => j !== i),
                      );
                      focusLast('[data-testid="profile-links"] .row-add');
                    }}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          {err('otherLinks') ? <p className="field-error">{err('otherLinks')}</p> : null}
          <Button
            size="sm"
            className="row-add"
            disabled={draft.otherLinks.length >= LIMITS.otherLinks}
            onClick={() => {
              set('otherLinks', [...draft.otherLinks, '']);
              focusLast('[data-testid="profile-links"] .row-item input');
            }}
          >
            Add another link
          </Button>
        </Section>

        <Section id="profile-work" title="Work authorization" badge={<Sensitive />} intro="How forms ask about your right to work in Canada.">
          <div className="form-grid">
            <Select label="Status in Canada" value={draft.workAuthorization} options={WORK_AUTH_OPTIONS} onChange={(v) => set('workAuthorization', v)} />
            <Select<TriState>
              label="Do you need visa sponsorship?"
              value={draft.requiresSponsorship}
              options={TRI_OPTIONS}
              onChange={(v) => set('requiresSponsorship', v)}
              hint="Not answered leaves the question on the form for you."
            />
          </div>
        </Section>

        <Section id="profile-terms" title="Salary, notice and relocation">
          <fieldset className="subgroup">
            <legend className="subgroup-legend">
              <span>Salary expectation</span> <Sensitive />
            </legend>
            <Checkbox label="Fill in a salary expectation when a form asks" checked={draft.salaryOn} onChange={(v) => set('salaryOn', v)} hint="Off: salary questions are left for you." />
            {draft.salaryOn ? (
              <div className="form-grid form-grid-3">
                <TextInput label="Minimum (CAD)" inputMode="numeric" value={draft.salaryMin} maxLength={9} error={err('salaryMin')} onChange={(e) => set('salaryMin', e.target.value)} />
                <TextInput label="Maximum (CAD)" inputMode="numeric" value={draft.salaryMax} maxLength={9} error={err('salaryMax')} onChange={(e) => set('salaryMax', e.target.value)} />
                <Select label="Period" value={draft.salaryPeriod} options={PERIOD_OPTIONS} onChange={(v) => set('salaryPeriod', v)} />
              </div>
            ) : null}
          </fieldset>
          <div className="form-grid">
            <TextInput label="Notice period" placeholder="e.g. 2 weeks" value={draft.noticePeriod} maxLength={LIMITS.noticePeriod} error={err('noticePeriod')} onChange={(e) => set('noticePeriod', e.target.value)} />
            <Select<TriState> label="Willing to relocate?" value={draft.relocationWilling} options={TRI_OPTIONS} onChange={(v) => set('relocationWilling', v)} />
          </div>
          <TextArea
            label="Places you would move to"
            hint="One per line, e.g. Toronto, ON. Cover letters mention relocation only for these places."
            className="textarea-short"
            value={draft.relocationLocations}
            error={err('relocationLocations')}
            onChange={(e) => set('relocationLocations', e.target.value)}
          />
        </Section>

        <Section
          id="profile-selfid"
          title="Voluntary self-identification"
          badge={<Sensitive />}
          intro="Optional questions some employers ask. Everything starts at “Prefer not to say”; change an answer only if you want Rozgar to fill it in."
        >
          <div className="form-grid">
            <Select label="Gender" value={draft.gender} options={GENDER_OPTIONS} onChange={(v) => set('gender', v)} />
            {draft.gender === 'self_describe' ? (
              <TextInput label="Your description" value={draft.genderSelfDescribe} maxLength={LIMITS.genderSelfDescribe} error={err('genderSelfDescribe')} onChange={(e) => set('genderSelfDescribe', e.target.value)} />
            ) : null}
            <Select label="Indigenous identity" value={draft.indigenous} options={YNP_OPTIONS} onChange={(v) => set('indigenous', v)} />
            <Select label="Member of a visible minority" value={draft.visibleMinority} options={YNP_OPTIONS} onChange={(v) => set('visibleMinority', v)} />
            <Select label="Person with a disability" value={draft.disability} options={YNP_OPTIONS} onChange={(v) => set('disability', v)} />
            <Select label="Veteran" value={draft.veteran} options={YNP_OPTIONS} onChange={(v) => set('veteran', v)} />
          </div>
        </Section>

        <Section
          id="profile-answers"
          title="Saved answers"
          intro="Your answers to questions that come up again and again. Rozgar fills them in word for word when a form asks the same question; they are never sent to the AI."
        >
          {draft.savedAnswers.length === 0 ? <p className="profile-empty">No saved answers yet.</p> : null}
          <ol className="answers" aria-label="Saved answers">
            {draft.savedAnswers.map((a, i) => (
              <li key={a.key} className="answer">
                <TextInput label={`Question ${i + 1}`} value={a.question} maxLength={LIMITS.question} error={err(`savedAnswers.${i}.question`)} onChange={(e) => updateAnswer(i, 'question', e.target.value)} />
                <TextArea label={`Answer ${i + 1}`} className="textarea-short" value={a.answer} maxLength={LIMITS.answer} error={err(`savedAnswers.${i}.answer`)} onChange={(e) => updateAnswer(i, 'answer', e.target.value)} />
                <Button
                  variant="ghost"
                  size="sm"
                  className="row-remove"
                  aria-label={`Remove saved answer ${i + 1}`}
                  onClick={() => {
                    set(
                      'savedAnswers',
                      draft.savedAnswers.filter((_, j) => j !== i),
                    );
                    setErrors({});
                    focusLast('[data-testid="profile-answers"] .row-add');
                  }}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ol>
          {err('savedAnswers') ? <p className="field-error">{err('savedAnswers')}</p> : null}
          <Button
            size="sm"
            className="row-add"
            disabled={draft.savedAnswers.length >= LIMITS.savedAnswers}
            onClick={() => {
              set('savedAnswers', [...draft.savedAnswers, { key: nextAnswerKey(), question: '', answer: '' }]);
              focusLast('[data-testid="profile-answers"] .answer input');
            }}
          >
            Add a saved answer
          </Button>
        </Section>

        <Section id="profile-motivation" title="Why you want these jobs" intro={null}>
          <Field
            label="Cover letter motivation"
            error={err('letterMotivation')}
            hint={
              <>
                Used word for word as the motivation paragraph of every cover letter (cut at a sentence end if a letter runs long). It is never sent to
                the AI, and the AI never writes motivation for you. Leave it empty for no motivation paragraph.{' '}
                <span className={`counter${motivationLeft < 100 ? ' counter-low' : ''}`} aria-live={motivationLeft < 100 ? 'polite' : 'off'}>
                  {draft.letterMotivation.length} / {LIMITS.letterMotivation} characters
                </span>
              </>
            }
          >
            {(p) => (
              <textarea
                {...p}
                className="input textarea motivation"
                value={draft.letterMotivation}
                maxLength={LIMITS.letterMotivation}
                onChange={(e) => set('letterMotivation', e.target.value)}
              />
            )}
          </Field>
        </Section>

        <div className="save-bar" data-testid="save-bar">
          {errorCount > 0 ? (
            <p className="save-state save-state-error" role="alert">
              <Icon name="alert" size={14} /> {errorCount === 1 ? 'One field needs a fix before you can save.' : `${errorCount} fields need a fix before you can save.`}
            </p>
          ) : (
            <p className="save-state" aria-live="polite">
              {dirty ? 'You have changes that are not saved.' : 'All changes saved.'}
            </p>
          )}
          <Button onClick={discard} disabled={!dirty || save.pending}>
            Discard changes
          </Button>
          <Button type="submit" variant="primary" busy={save.pending} disabled={!dirty}>
            Save profile
          </Button>
        </div>
      </form>
    </Screen>
  );
}
