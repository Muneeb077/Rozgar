/**
 * First-run setup (M3-5). Opens at every start until the user finishes it; keeps its place between
 * starts (`model.ts`). Six steps in order, each one doable here or on its full screen, each one
 * skippable: nothing in the setup is required for the app to work, it only gets the user to a first
 * useful review queue sooner.
 *
 *   ┌ steps (sequence) ┐ ┌ current step ──────────────────────────┐
 *   │ 1 ● Resume       │ │ title, why it matters, the controls     │
 *   │ 2 ○ Your details │ │ …                                       │
 *   │ …                │ │ Back            Skip this step / Next   │
 *   └──────────────────┘ └─────────────────────────────────────────┘
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, call, ConfirmDialog, ErrorState, Icon, Screen, Spinner, useIpc, useNavigationGuard, useRouter } from '../../ui';
import {
  advance,
  aiReady,
  complete,
  loadProgress,
  openSteps,
  prevStep,
  saveProgress,
  stepState,
  STEPS,
  type OnboardingProgress,
  type SetupFacts,
  type StepId,
  type StepState,
} from './model';
import { AiStep, DiscoveryStep, ExtrasStep, ProfileStep, ResumeStep, TrackerStep, type StepProps } from './steps';
import './onboarding.css';

const STATE_WORDS: Record<StepState, string> = { done: 'Done', skipped: 'Skipped for now', todo: 'To do' };

async function loadSetup() {
  const [view, profile, items, history] = await Promise.all([
    call('settings.get'),
    call('profile.get'),
    call('content.list'),
    call('discovery.history', { limit: 1 }),
  ]);
  const configured = view.status.secretsConfigured;
  const facts: SetupFacts = {
    resumeItems: items.filter((i) => i.source.kind === 'tex').length,
    profileBasics: profile.contact.firstName.trim() !== '' && profile.contact.lastName.trim() !== '' && profile.contact.email.trim() !== '',
    aiReady: aiReady(view.settings.ai, configured['anthropic_api_key'] === true),
    trackerFolder: view.settings.tracker.folder,
    adzunaReady: configured['adzuna_app_id'] === true && configured['adzuna_app_key'] === true && view.settings.discovery.sources.adzuna.enabled,
    gmailConnected: view.status.gmail.connected,
    discoveryRuns: history.length,
  };
  return { view, profile, items, history, facts };
}

export type SetupData = Awaited<ReturnType<typeof loadSetup>>;

export function OnboardingScreen() {
  const { navigate } = useRouter();
  const [progress, setProgress] = useState<OnboardingProgress>(() => loadProgress());
  const data = useIpc(loadSetup, []);
  const facts = data.data?.facts ?? null;

  useEffect(() => saveProgress(progress), [progress]);

  // B3-A12: a step with typed-but-unsaved input (Your details) asks before the user moves on, leaves
  // the setup or closes the window.
  const [dirty, setDirty] = useState(false);
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  useNavigationGuard(dirty, 'What you typed in this step is not saved yet.');
  const guardStep = (move: () => void) => {
    if (dirty) setLeaving(() => move);
    else move();
  };

  const go = useCallback((current: StepId) => setProgress((p) => ({ ...p, current })), []);
  const markDone = useCallback((id: StepId) => setProgress((p) => complete(p, id)), []);
  const current = STEPS.find((s) => s.id === progress.current) ?? STEPS[0]!;
  const index = STEPS.indexOf(current);
  const state = stepState(current.id, facts, progress);
  const last = index === STEPS.length - 1;

  const finish = () => {
    const next = { ...progress, finished: true };
    saveProgress(next);
    setProgress(next);
    // B4-01: tells main the setup is finished, which arms the scheduled searches. Best effort: if it
    // fails, the first search started later arms them too (the pre-M4 rule).
    void call('app.finishSetup').catch(() => undefined);
    navigate({ id: 'review' }, { replace: true });
  };

  const props: StepProps | null = data.data
    ? { data: data.data, reload: data.reload, done: state === 'done', onDone: () => markDone(current.id), navigate, onDirty: setDirty }
    : null;

  return (
    <Screen
      title="Set up Rozgar"
      description="Six short steps to your first review queue. Leave whenever you like: the setup opens again where you stopped until you finish it."
      actions={
        <Button variant="ghost" onClick={() => navigate({ id: 'review', via: 'onboarding' })}>
          Leave setup for now
        </Button>
      }
      layout="wide"
      testId="onboarding"
    >
      <div className="setup">
        <nav className="setup-rail" aria-label="Setup steps">
          <ol>
            {STEPS.map((s, i) => {
              const st = stepState(s.id, facts, progress);
              const here = s.id === current.id;
              return (
                <li key={s.id} className={`setup-rail-item is-${st}${here ? ' is-current' : ''}`} data-testid={`setup-step-${s.id}`} data-state={st}>
                  <button type="button" className="setup-rail-btn" aria-current={here ? 'step' : undefined} onClick={() => guardStep(() => go(s.id))}>
                    <span className="setup-mark" aria-hidden="true">
                      {st === 'done' ? <Icon name="check" size={13} /> : i + 1}
                    </span>
                    <span className="setup-rail-text">
                      <span className="setup-rail-title">{s.title}</span>
                      <span className="setup-rail-state">
                        {STATE_WORDS[st]}
                        {s.optional ? ', optional' : ''}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        <section className="setup-pane" aria-labelledby="setup-step-title" data-testid="setup-pane">
          <header className="setup-pane-head">
            <p className="setup-count">
              Step {index + 1} of {STEPS.length}
              {current.optional ? ' (optional)' : ''}
            </p>
            <h3 className="setup-step-title" id="setup-step-title">
              {current.title}
            </h3>
            <p className="setup-step-summary">{current.summary}</p>
          </header>

          <div className="setup-body">
            {data.status === 'loading' ? (
              <Spinner label="Loading your setup" />
            ) : data.status === 'error' || !props ? (
              <ErrorState error={data.error!} onRetry={data.reload} />
            ) : current.id === 'resume' ? (
              <ResumeStep {...props} />
            ) : current.id === 'profile' ? (
              <ProfileStep {...props} />
            ) : current.id === 'ai' ? (
              <AiStep {...props} />
            ) : current.id === 'tracker' ? (
              <TrackerStep {...props} />
            ) : current.id === 'extras' ? (
              <ExtrasStep {...props} />
            ) : (
              <DiscoveryStep {...props} openSteps={openSteps(facts, progress)} onOpenStep={(id) => guardStep(() => go(id))} />
            )}
          </div>

          <footer className="setup-foot">
            {prevStep(current.id) ? (
              <Button variant="ghost" onClick={() => guardStep(() => go(prevStep(current.id)!))}>
                Back
              </Button>
            ) : (
              <span />
            )}
            {last ? (
              <Button variant="primary" icon="check" onClick={() => guardStep(finish)} data-testid="setup-finish">
                Finish setup
              </Button>
            ) : (
              <Button
                variant={state === 'done' ? 'primary' : 'secondary'}
                onClick={() => guardStep(() => setProgress((p) => advance(p, current.id, state)))}
                data-testid="setup-next"
              >
                {state === 'done' ? 'Next step' : 'Skip this step'}
              </Button>
            )}
          </footer>
        </section>
      </div>
      <ConfirmDialog
        open={leaving !== null}
        title="Leave this step without saving?"
        confirmLabel="Leave and discard what I typed"
        cancelLabel="Stay on this step"
        confirmVariant="danger"
        onCancel={() => setLeaving(null)}
        onConfirm={() => {
          const move = leaving;
          setLeaving(null);
          setDirty(false);
          move?.();
        }}
      >
        <p>What you typed in this step is not saved yet. Save it first, or leave and lose it.</p>
      </ConfirmDialog>
    </Screen>
  );
}
