/**
 * The six setup steps. Each one does the smallest useful part of a full screen (Content, Profile,
 * Settings) and links there for the rest. Native dialogs (resume file, tracker folder) and the OS
 * confirmation (cloud AI, Gmail) are shown by main, never here.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { LlmProviderId, OllamaStatus, Province, SecretName, SourceId } from '../../../../shared/contracts';
import type { DiscoveryRunSummary } from '../../../../shared/contracts/ipc';
import {
  Badge,
  Button,
  call,
  ConfirmDialog,
  ErrorState,
  Icon,
  plural,
  PROVINCE_LABELS,
  refreshNotices,
  Select,
  SOURCE_LABELS,
  Spinner,
  TextArea,
  TextInput,
  useAction,
  useIpc,
  useToast,
  UiError,
  type RouteLocation,
} from '../../ui';
import { ImportSummary, type ImportOutcome } from '../content/ImportPanel';
import { LIMITS, TRI_LABELS, WORK_AUTH_LABELS, type TriState, type WorkAuthorization } from '../profile/model';
import { CloudTerms } from '../settings/AiPanel';
import { SecretRow } from '../settings/KeysPanel';
import { enablesCloudAi, reauthHint, TASKS } from '../settings/model';
import { OllamaStatusLine } from '../settings/OllamaStatus';
import '../settings/settings.css';
import type { SetupData } from './OnboardingScreen';
import type { StepDef, StepId } from './model';

export interface StepProps {
  data: SetupData;
  reload: () => void;
  /** The step is done (from the app data or finished here). */
  done: boolean;
  /** Mark the step finished here. */
  onDone: () => void;
  navigate: (to: RouteLocation, opts?: { replace?: boolean }) => void;
  /** The step has typed-but-unsaved input (B3-A12): moving to another step asks first. */
  onDirty?: (dirty: boolean) => void;
}

/** A link to a full screen; the shell then shows "Back to setup" until the user returns (B3-A03). */
function Elsewhere({ to, label, navigate }: { to: RouteLocation; label: string; navigate: StepProps['navigate'] }) {
  return (
    <button type="button" className="link-btn" onClick={() => navigate({ ...to, via: 'onboarding' })}>
      {label}
    </button>
  );
}

function DoneLine({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <p className="setup-done" role="status" data-testid={testId}>
      <Icon name="check" size={14} /> {children}
    </p>
  );
}

// ---------------------------------------------------------------------------------------------
// 1. Master resume
// ---------------------------------------------------------------------------------------------

export function ResumeStep({ data, reload, navigate }: StepProps) {
  const toast = useToast();
  const [last, setLast] = useState<ImportOutcome | null>(null);
  const count = data.facts.resumeItems;
  const importTex = useAction(
    async () => {
      const result = await call('content.importTex');
      if (result === null) return;
      setLast({ kind: 'tex', what: 'Master resume', result });
      reload();
    },
    { onError: (e) => toast({ tone: 'error', message: `The resume was not imported. ${e.message}` }) },
  );
  return (
    <div className="setup-step" data-testid="step-resume">
      <p>
        Choose your resume&rsquo;s <strong>.tex</strong> file. Rozgar splits it into roles, projects, bullets and skills, and tailors every
        application from these entries only. It never adds anything you did not write.
      </p>
      <p className="setup-privacy">
        <Icon name="lock" size={13} /> Your resume stays in Rozgar&rsquo;s encrypted database on this computer.
      </p>
      <div className="setup-actions">
        <Button variant={count === 0 ? 'primary' : 'secondary'} icon="doc" busy={importTex.pending} onClick={() => void importTex.run()}>
          {count === 0 ? 'Import master resume…' : 'Import it again…'}
        </Button>
      </div>
      {last ? <ImportSummary outcome={last} testId="setup-import-result" /> : null}
      {count > 0 ? <DoneLine testId="resume-done">{plural(count, 'entry', 'entries')} from your resume are in your content pool.</DoneLine> : null}
      <p className="setup-more">
        GitHub projects, a portfolio site or notes can be added later in{' '}
        <Elsewhere to={{ id: 'content' }} label="Content" navigate={navigate} />.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// 2. Profile basics
// ---------------------------------------------------------------------------------------------

const PROVINCES = Object.keys(PROVINCE_LABELS) as Province[];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const tri = (v: boolean | null): TriState => (v === null ? 'unset' : v ? 'yes' : 'no');

interface ProfileBasics {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  city: string;
  province: Province | '';
  workAuthorization: WorkAuthorization;
  requiresSponsorship: TriState;
  letterMotivation: string;
}

const basicsOf = (p: SetupData['profile']): ProfileBasics => ({
  firstName: p.contact.firstName,
  lastName: p.contact.lastName,
  email: p.contact.email,
  phone: p.contact.phone,
  city: p.contact.city,
  province: p.contact.province ?? '',
  workAuthorization: p.workAuthorization,
  requiresSponsorship: tri(p.requiresSponsorship),
  letterMotivation: p.letterMotivation,
});

/** Typed but not saved yet (B3-A12): compared as saved (trimmed). */
export function basicsDirty(f: ProfileBasics, saved: ProfileBasics): boolean {
  return (Object.keys(f) as (keyof ProfileBasics)[]).some((k) => String(f[k]).trim() !== String(saved[k]).trim());
}

export function ProfileStep({ data, reload, done, navigate, onDirty }: StepProps) {
  const toast = useToast();
  const p = data.profile;
  const [f, setF] = useState<ProfileBasics>(() => basicsOf(p));
  // Reported from the handlers (not an effect), so a click right after typing or saving sees it.
  useEffect(() => () => onDirty?.(false), [onDirty]);
  const [tried, setTried] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => {
    const next = { ...f, [k]: v };
    setF(next);
    onDirty?.(basicsDirty(next, basicsOf(p)));
  };
  const errors: Partial<Record<keyof typeof f, string>> = {};
  if (f.firstName.trim() === '') errors.firstName = 'Enter your first name.';
  if (f.lastName.trim() === '') errors.lastName = 'Enter your last name.';
  if (!EMAIL.test(f.email.trim())) errors.email = 'Enter the email address employers should use.';
  const shown = (k: keyof typeof f) => (tried ? errors[k] : undefined);

  const save = useAction(async () => {
    setTried(true);
    if (Object.keys(errors).length > 0) throw new UiError('INVALID_INPUT', 'Fill in the highlighted fields first.');
    await call('profile.set', {
      contact: {
        firstName: f.firstName.trim(),
        lastName: f.lastName.trim(),
        email: f.email.trim(),
        phone: f.phone.trim(),
        city: f.city.trim(),
        province: f.province === '' ? null : f.province,
      },
      workAuthorization: f.workAuthorization,
      requiresSponsorship: f.requiresSponsorship === 'unset' ? null : f.requiresSponsorship === 'yes',
      letterMotivation: f.letterMotivation.trim(),
    });
    onDirty?.(false);
    toast({ tone: 'success', message: 'Your details were saved.' });
    reload();
  });

  return (
    <form
      className="setup-step"
      data-testid="step-profile"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save.run();
      }}
    >
      <p>Rozgar fills these into application forms. They are never sent to an AI: cloud requests have them removed first.</p>
      <div className="setup-grid">
        <TextInput label="First name" autoComplete="given-name" value={f.firstName} maxLength={LIMITS.name} error={shown('firstName')} onChange={(e) => set('firstName', e.target.value)} />
        <TextInput label="Last name" autoComplete="family-name" value={f.lastName} maxLength={LIMITS.name} error={shown('lastName')} onChange={(e) => set('lastName', e.target.value)} />
        <TextInput label="Email" type="email" autoComplete="email" value={f.email} maxLength={LIMITS.email} error={shown('email')} onChange={(e) => set('email', e.target.value)} />
        <TextInput label="Phone" type="tel" autoComplete="tel" value={f.phone} maxLength={LIMITS.phone} onChange={(e) => set('phone', e.target.value)} />
        <TextInput label="City" autoComplete="address-level2" value={f.city} maxLength={LIMITS.city} onChange={(e) => set('city', e.target.value)} />
        <Select<Province | ''>
          label="Province or territory"
          value={f.province}
          options={[{ value: '', label: 'Not set' }, ...PROVINCES.map((v) => ({ value: v, label: PROVINCE_LABELS[v] }))]}
          onChange={(v) => set('province', v)}
        />
        <Select<WorkAuthorization>
          label="Status in Canada"
          value={f.workAuthorization}
          options={(Object.keys(WORK_AUTH_LABELS) as WorkAuthorization[]).map((v) => ({ value: v, label: WORK_AUTH_LABELS[v] }))}
          onChange={(v) => set('workAuthorization', v)}
        />
        <Select<TriState>
          label="Do you need visa sponsorship?"
          value={f.requiresSponsorship}
          options={(Object.keys(TRI_LABELS) as TriState[]).map((v) => ({ value: v, label: TRI_LABELS[v] }))}
          onChange={(v) => set('requiresSponsorship', v)}
        />
      </div>
      <TextArea
        label="Cover-letter motivation paragraph (used word for word in every letter; optional)"
        hint={
          <>
            Rozgar pastes this paragraph, exactly as you write it, into every cover letter it drafts for you. Write
            why this kind of work interests you, for example: &ldquo;I enjoy building tools that small teams rely on every day, and I want to keep
            learning from the people who use them.&rdquo; Leave out wishes meant for you only (salary, remote only). Rozgar does not check it
            against your resume; leave it empty for no such paragraph.
          </>
        }
        rows={3}
        maxLength={LIMITS.letterMotivation}
        value={f.letterMotivation}
        onChange={(e) => set('letterMotivation', e.target.value)}
      />
      <LetterPreview motivation={f.letterMotivation} name={`${f.firstName} ${f.lastName}`.trim()} />
      {save.error && save.error.code !== 'INVALID_INPUT' ? <ErrorState error={save.error} title="Not saved" /> : null}
      {save.error?.code === 'INVALID_INPUT' ? (
        <p className="settings-error" role="alert">
          <Icon name="alert" size={13} /> {save.error.message}
        </p>
      ) : null}
      <div className="setup-actions">
        <Button type="submit" variant="primary" icon="check" busy={save.pending}>
          Save details
        </Button>
        {done ? <DoneLine testId="profile-done">Saved.</DoneLine> : null}
      </div>
      <p className="setup-more">
        Links, salary, notice period, saved answers and optional self-identification are in{' '}
        <Elsewhere to={{ id: 'profile' }} label="Profile" navigate={navigate} />.
      </p>
    </form>
  );
}

/**
 * B3-A09: where the motivation paragraph lands in a letter (after the paragraphs written from the
 * resume, before the closing), with the user's own text as typed.
 */
function LetterPreview({ motivation, name }: { motivation: string; name: string }) {
  const text = motivation.trim();
  return (
    <figure className="letter-preview" data-testid="motivation-preview">
      <figcaption className="letter-preview-cap">Where it goes in each cover letter</figcaption>
      <div className="letter-preview-page">
        <p className="letter-preview-frame">Dear hiring team at the employer,</p>
        <p className="letter-preview-frame">Opening line naming the job.</p>
        <p className="letter-preview-frame">Paragraphs Rozgar writes from your resume for this posting.</p>
        <p className={text === '' ? 'letter-preview-yours is-empty' : 'letter-preview-yours'} data-testid="motivation-preview-text">
          {text === '' ? 'Your paragraph would go here. Empty: the letter has no such paragraph.' : text}
        </p>
        <p className="letter-preview-frame">Closing line.</p>
        <p className="letter-preview-frame">
          Sincerely,
          <br />
          {name === '' ? 'Your name' : name}
        </p>
      </div>
    </figure>
  );
}

// ---------------------------------------------------------------------------------------------
// 3. AI: local (Ollama) or cloud (Claude)
// ---------------------------------------------------------------------------------------------

type AiChoice = 'local' | 'cloud';

export function AiStep({ data, reload, done, onDone, navigate }: StepProps) {
  const toast = useToast();
  const ai = data.view.settings.ai;
  const configured = data.view.status.secretsConfigured;
  const usesClaude = !ai.localOnly && TASKS.some((t) => ai.providerByTask[t] === 'claude');
  // Nothing chosen yet (the defaults name Claude but no key is saved): start on the private option.
  const [choice, setChoice] = useState<AiChoice>(usesClaude && configured['anthropic_api_key'] === true ? 'cloud' : 'local');
  const [ollama, setOllama] = useState<OllamaStatus | null>(null);
  const [model, setModel] = useState(ai.ollama.model);
  const [keySaved, setKeySaved] = useState(configured['anthropic_api_key'] === true);
  const [confirming, setConfirming] = useState(false);
  const onStatus = useCallback(
    (s: OllamaStatus) => {
      setOllama(s);
      setModel((m) => (m.trim() === '' && s.models.length > 0 ? s.models[0]! : m));
    },
    [],
  );
  const all = (p: LlmProviderId) => Object.fromEntries(TASKS.map((t) => [t, p])) as typeof ai.providerByTask;

  const useLocal = useAction(async () => {
    if (model.trim() === '') throw new UiError('INVALID_INPUT', 'Enter the name of an installed Ollama model first.');
    await call('settings.set', { ai: { ...ai, localOnly: true, providerByTask: all('ollama'), ollama: { ...ai.ollama, model: model.trim() } } });
    toast({ tone: 'success', message: 'Rozgar will use Ollama on this computer.' });
    onDone();
    reload();
  });
  const cloudNext = { ...ai, localOnly: false, providerByTask: all('claude') };
  const useCloud = useAction(
    async () => {
      await call('settings.set', { ai: cloudNext });
      setConfirming(false);
      toast({ tone: 'success', message: 'Rozgar will use Claude.' });
      onDone();
      reload();
    },
    { onError: () => setConfirming(false) },
  );

  return (
    <div className="setup-step" data-testid="step-ai">
      <fieldset className="setup-choices">
        <legend>Where should AI run?</legend>
        <label className={`setup-choice${choice === 'local' ? ' is-chosen' : ''}`}>
          <input type="radio" name="ai-choice" value="local" checked={choice === 'local'} onChange={() => setChoice('local')} />
          <span className="setup-choice-text">
            <span className="setup-choice-title">On this computer (Ollama)</span>
            <span className="setup-choice-desc">Free and private: nothing leaves this computer. Slower, and needs a recent computer.</span>
          </span>
        </label>
        <label className={`setup-choice${choice === 'cloud' ? ' is-chosen' : ''}`}>
          <input type="radio" name="ai-choice" value="cloud" checked={choice === 'cloud'} onChange={() => setChoice('cloud')} />
          <span className="setup-choice-text">
            <span className="setup-choice-title">Claude (cloud)</span>
            <span className="setup-choice-desc">Better letters and answers, fast. Needs an Anthropic API key; you pay Anthropic per use.</span>
          </span>
        </label>
      </fieldset>

      {choice === 'local' ? (
        <div className="setup-sub" data-testid="ai-local">
          <OllamaStatusLine address={ai.ollama.baseUrl} onStatus={onStatus} />
          {ollama?.reachable && ollama.models.length > 0 ? (
            <Select label="Model" value={model} options={[...new Set([model, ...ollama.models])].filter((m) => m !== '').map((m) => ({ value: m, label: m }))} onChange={setModel} />
          ) : (
            <TextInput label="Model" hint="The model name as Ollama lists it, for example llama3.1:8b." value={model} maxLength={100} spellCheck={false} onChange={(e) => setModel(e.target.value)} />
          )}
          {useLocal.error ? <ErrorState error={useLocal.error} title="Not saved" /> : null}
          <div className="setup-actions">
            <Button variant="primary" icon="lock" busy={useLocal.pending} onClick={() => void useLocal.run()}>
              Use Ollama
            </Button>
          </div>
        </div>
      ) : (
        <div className="setup-sub" data-testid="ai-cloud">
          <ul className="key-rows">
            <SecretRow name="anthropic_api_key" configured={keySaved} onSecret={(_n, c) => setKeySaved(c)} />
          </ul>
          <CloudTerms />
          {useCloud.error ? <ErrorState error={useCloud.error} title="Not saved" /> : null}
          <div className="setup-actions">
            <Button
              variant="primary"
              icon="globe"
              disabled={!keySaved}
              busy={useCloud.pending}
              onClick={() => {
                // Always confirmed here: this is the moment the user agrees to send text to Anthropic.
                useCloud.reset();
                setConfirming(true);
              }}
            >
              Use Claude
            </Button>
            {!keySaved ? <span className="settings-muted">Save your API key first.</span> : null}
          </div>
        </div>
      )}
      {done ? <DoneLine testId="ai-done">AI is set up.</DoneLine> : null}
      <p className="setup-more">
        You can pick a provider and model per task in <Elsewhere to={{ id: 'settings' }} label="Settings, AI" navigate={navigate} />.
      </p>
      <ConfirmDialog
        open={confirming}
        title="Turn on cloud AI?"
        confirmLabel="Turn on cloud AI"
        busy={useCloud.pending}
        onConfirm={() => void useCloud.run()}
        onCancel={() => setConfirming(false)}
      >
        <CloudTerms />
        <p className="settings-reauth">
          <Icon name="lock" size={14} /> {enablesCloudAi(ai, cloudNext) ? `${reauthHint()} ` : ''}If you cancel, nothing changes.
        </p>
      </ConfirmDialog>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// 4. Tracker folder
// ---------------------------------------------------------------------------------------------

export function TrackerStep({ data, reload }: StepProps) {
  const folder = data.facts.trackerFolder;
  const choose = useAction(async () => {
    const r = await call('settings.chooseTrackerFolder');
    if (r !== null) reload();
  });
  return (
    <div className="setup-step" data-testid="step-tracker">
      <p>
        Rozgar keeps a spreadsheet, <strong>Tracker.xlsx</strong>, with one row per application. Open it in Excel or Numbers whenever you
        like: when you change a status to Interview or Rejected, Rozgar reads it back.
      </p>
      <p className="setup-privacy">
        <Icon name="lock" size={13} /> Pick a folder on this computer, not one inside iCloud Drive, OneDrive, Dropbox or Google Drive: the
        tracker holds job descriptions and your statuses.
      </p>
      {choose.error ? <ErrorState error={choose.error} title="Folder not set" /> : null}
      <div className="setup-actions">
        <Button variant={folder ? 'secondary' : 'primary'} icon="doc" busy={choose.pending} onClick={() => void choose.run()}>
          {folder ? 'Choose another folder…' : 'Choose folder…'}
        </Button>
      </div>
      {folder ? (
        <DoneLine testId="tracker-done">
          Tracker folder: <span className="settings-path">{folder}</span>
        </DoneLine>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// 5. Adzuna and Gmail (optional)
// ---------------------------------------------------------------------------------------------

export function ExtrasStep({ data, reload, navigate }: StepProps) {
  const toast = useToast();
  const view = data.view;
  const [configured, setConfigured] = useState<Partial<Record<SecretName, boolean>>>(view.status.secretsConfigured);
  const onSecret = (name: SecretName, on: boolean) => setConfigured((c) => ({ ...c, [name]: on }));
  const adzunaKeys = configured['adzuna_app_id'] === true && configured['adzuna_app_key'] === true;
  const discovery = view.settings.discovery;
  const adzunaOn = discovery.sources.adzuna.enabled;
  const gmailKeys = configured['gmail_client_id'] === true && configured['gmail_client_secret'] === true;
  const gmail = view.status.gmail;

  const enableAdzuna = useAction(async () => {
    await call('settings.set', { discovery: { ...discovery, sources: { ...discovery.sources, adzuna: { ...discovery.sources.adzuna, enabled: true } } } });
    toast({ tone: 'success', message: 'Adzuna is on.' });
    reload();
  });
  const connect = useAction(async () => {
    const r = await call('gmail.connect');
    toast({ tone: 'success', message: r.email ? `Gmail connected: ${r.email}.` : 'Gmail connected.' });
    reload();
  });

  return (
    <div className="setup-step" data-testid="step-extras">
      <p>Both are optional. Without them Rozgar still searches employers&rsquo; own job boards, and you apply through forms or links.</p>

      <section className="setup-sub" aria-labelledby="extras-adzuna">
        <h4 className="setup-sub-title" id="extras-adzuna">
          Adzuna job search
        </h4>
        <p className="setup-sub-desc">Free API keys from developer.adzuna.com add postings from across Canada for your saved searches.</p>
        <ul className="key-rows">
          <SecretRow name="adzuna_app_id" configured={configured['adzuna_app_id'] === true} onSecret={onSecret} />
          <SecretRow name="adzuna_app_key" configured={configured['adzuna_app_key'] === true} onSecret={onSecret} />
        </ul>
        <div className="setup-actions">
          {adzunaOn ? (
            <DoneLine testId="adzuna-on">{adzunaKeys ? 'Adzuna is on.' : 'Adzuna is on; save both keys to use it.'}</DoneLine>
          ) : (
            <Button icon="check" disabled={!adzunaKeys} busy={enableAdzuna.pending} onClick={() => void enableAdzuna.run()}>
              Turn on Adzuna
            </Button>
          )}
        </div>
        {enableAdzuna.error ? <ErrorState error={enableAdzuna.error} title="Not saved" /> : null}
      </section>

      <section className="setup-sub" aria-labelledby="extras-gmail">
        <h4 className="setup-sub-title" id="extras-gmail">
          Gmail drafts
        </h4>
        <p className="setup-sub-desc">
          For postings that ask for an email, Rozgar writes a Gmail draft with your letter and resume. Rozgar only ever creates drafts: you
          send them yourself. (Google&rsquo;s permission screen says &ldquo;Manage drafts and send emails&rdquo;, the narrowest permission that
          allows drafts; Rozgar never sends.) You need your own Google OAuth client; Settings, Keys &amp; connections explains how.
        </p>
        <ul className="key-rows">
          <SecretRow name="gmail_client_id" configured={configured['gmail_client_id'] === true} onSecret={onSecret} />
          <SecretRow name="gmail_client_secret" configured={configured['gmail_client_secret'] === true} onSecret={onSecret} />
        </ul>
        <div className="setup-actions">
          {gmail.connected ? (
            <DoneLine testId="gmail-connected">Gmail connected{gmail.email ? `: ${gmail.email}` : ''}.</DoneLine>
          ) : (
            <>
              <Button icon="external" disabled={!gmailKeys} busy={connect.pending} onClick={() => void connect.run()}>
                Connect Gmail
              </Button>
              <span className="settings-muted">
                {gmailKeys ? `Google opens in your browser. ${reauthHint()}` : 'Save both values first.'}
              </span>
            </>
          )}
        </div>
        {connect.error ? <ErrorState error={connect.error} title="Gmail not connected" /> : null}
      </section>
      <p className="setup-more">
        Jooble, a GitHub token and disconnecting are in <Elsewhere to={{ id: 'settings' }} label="Settings" navigate={navigate} />.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// 6. First discovery run
// ---------------------------------------------------------------------------------------------

const SOURCE_IDS = new Set<string>(Object.keys(SOURCE_LABELS));
const COMPONENT_LABELS: Record<string, string> = { scoring: 'Scoring', tracker: 'Tracker', companies: 'Company list', discovery: 'Search', llm: 'AI' };

/**
 * B3-A02: a run's problems, with job sources counted once each (one source can fail for many
 * company boards) and every other problem (scoring, tracker…) listed on its own line.
 */
export function runProblems(run: Pick<DiscoveryRunSummary, 'errors'>): { sources: string[]; other: DiscoveryRunSummary['errors'] } {
  const sources = [...new Set(run.errors.map((e) => e.component).filter((c) => SOURCE_IDS.has(c)))];
  const other = run.errors.filter((e) => !SOURCE_IDS.has(e.component));
  return { sources, other: other.filter((e, i) => other.findIndex((o) => o.component === e.component && o.message === e.message) === i) };
}

function RunProblems({ run, aiReady, onOpenStep }: { run: DiscoveryRunSummary; aiReady: boolean; onOpenStep: (id: StepId) => void }) {
  const { sources, other } = runProblems(run);
  if (sources.length === 0 && other.length === 0) return null;
  return (
    <div className="setup-problems" data-testid="discovery-problems">
      {sources.length > 0 ? (
        <p className="settings-muted">
          {plural(sources.length, 'source')} had a problem ({sources.map((s) => SOURCE_LABELS[s as SourceId]).join(', ')}); the review queue shows
          the details.
        </p>
      ) : null}
      {other.length > 0 ? (
        <ul className="setup-problem-list">
          {other.map((e, i) => (
            <li key={`${e.component}-${i}`}>
              <Icon name="alert" size={13} /> <strong>{COMPONENT_LABELS[e.component] ?? e.component}:</strong> {e.message}
              {e.component === 'scoring' && !aiReady ? (
                <>
                  {' '}
                  Scoring needs AI:{' '}
                  <button type="button" className="link-btn" onClick={() => onOpenStep('ai')}>
                    choose where AI runs
                  </button>
                  .
                </>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function DiscoveryStep({ data, reload, navigate, openSteps, onOpenStep }: StepProps & { openSteps: StepDef[]; onOpenStep: (id: StepId) => void }) {
  /** The run this step started; the facts are refreshed once it shows in the history. */
  const [startedRun, setStartedRun] = useState<string | null>(null);
  const lastRun = data.history[0] ?? null;
  const waiting = startedRun !== null && lastRun?.runId !== startedRun;
  const status = useIpc(() => call('discovery.status'), [], { pollMs: (s) => (s?.state === 'running' || waiting ? 1000 : undefined) });
  const running = status.data?.state === 'running';
  const sources = Object.values(data.view.settings.discovery.sources).filter((s) => s.enabled).length;
  const searches = data.view.settings.discovery.searches.length;

  const run = useAction(async () => {
    const r = await call('discovery.runNow');
    if (!r.started) throw new UiError('FAILED', 'A search is already running. Wait for it to finish.');
    setStartedRun(r.runId);
    status.reload();
  });
  const finished = waiting && status.data !== undefined && status.data.state !== 'running' && status.data.runId === startedRun;
  useEffect(() => {
    if (!finished) return;
    reload();
    refreshNotices();
  }, [finished, reload]);

  return (
    <div className="setup-step" data-testid="step-discovery">
      <p>
        Rozgar searches {plural(sources, 'source')}
        {searches > 0 ? ` with ${plural(searches, 'saved search', 'saved searches')}` : ''}, scores each posting against your resume and
        puts the best matches in your review queue. After this, it searches twice a day on its own.
      </p>
      {data.facts.resumeItems === 0 ? (
        <p className="settings-inline-warn">
          <Icon name="alert" size={13} /> Import your master resume first: without it, nothing can be scored.
        </p>
      ) : null}
      <div className="setup-actions">
        <Button variant={lastRun ? 'secondary' : 'primary'} icon="play" busy={run.pending || running} disabled={running} onClick={() => void run.run()}>
          {lastRun ? 'Search again' : 'Find jobs now'}
        </Button>
        {running ? (
          <span className="settings-muted" role="status">
            <Spinner size={14} label={null} /> Searching… {status.data!.progress.sourcesDone} of {status.data!.progress.sourcesTotal} sources,{' '}
            {plural(status.data!.progress.jobsNew, 'new job')} so far.
          </span>
        ) : null}
      </div>
      {run.error ? <ErrorState error={run.error} title="Search not started" /> : null}
      {lastRun && !running ? (
        <div data-testid="discovery-done">
          <DoneLine>
            Last search found {plural(lastRun.jobsFound, 'posting')}, {plural(lastRun.jobsNew, 'new one')}.{' '}
            <button type="button" className="link-btn" onClick={() => navigate({ id: 'review', via: 'onboarding' })}>
              Open the review queue
            </button>
          </DoneLine>
          <RunProblems run={lastRun} aiReady={data.facts.aiReady} onOpenStep={onOpenStep} />
        </div>
      ) : null}
      {openSteps.length > 0 ? (
        <div className="setup-open" data-testid="setup-open-steps">
          <p>Still open (you can do these later on their own screens):</p>
          <ul>
            {openSteps.map((s) => (
              <li key={s.id}>
                <button type="button" className="link-btn" onClick={() => onOpenStep(s.id)}>
                  {s.title}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <Badge tone="good" icon="check">
          Everything is set up
        </Badge>
      )}
      <p className="setup-more">
        Finishing the setup opens the review queue. You review and approve every resume, letter and answer before Rozgar fills anything,
        and you always press Submit and Send yourself.
      </p>
    </div>
  );
}
