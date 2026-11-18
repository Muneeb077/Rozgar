/**
 * The review itself, for one prepared application: tabs (resume, cover letter, answers) on the left,
 * the sign-off rail on the right. Holds the unsaved edits, the approval and the apply actions.
 */
import { useEffect, useMemo, useState } from 'react';
import type { Application, ApplicationDraftEdits, FillResult, PreparedApplication } from '../../../../shared/contracts';
import {
  Badge,
  Button,
  call,
  CHANNEL_LABELS,
  ConfirmDialog,
  Icon,
  openExternal,
  StatusBadge,
  Tabs,
  useAction,
  useIpc,
  useNavigationGuard,
  useToast,
  type UiError,
} from '../../ui';
import { usePendingConfirmations } from '../applications/pending';
import { AiPreview } from './AiPreview';
import { AnswersTab } from './AnswersTab';
import { LetterTab } from './LetterTab';
import {
  actionsFor,
  answerEdits,
  approvalOf,
  approvalView,
  assembleLetterText,
  blankRequired,
  buildReview,
  explainMessage,
  isSubmitted,
  letterChanged,
  type ActionId,
} from './model';
import { ResumeTab } from './ResumeTab';
import { SignOff } from './SignOff';

type TabKey = 'resume' | 'letter' | 'answers';

export function ReviewBody({ initial, onPrepareAgain }: { initial: PreparedApplication; onPrepareAgain: (jobId: number) => void }) {
  const toast = useToast();
  const pendingCtx = usePendingConfirmations();
  const [prepared, setPrepared] = useState(initial);
  const [previous, setPrevious] = useState<Application | null>(null);
  const app = prepared.application;
  const pool = useIpc(() => call('content.list'), []);
  // Profile: tells saved answers and the motivation paragraph apart. Optional: the review works without it.
  const profile = useIpc(() => call('profile.get'), []);
  const meta = useIpc(() => call('applications.list'), [app.id, app.status]);
  const item = meta.data?.find((i) => i.application.id === app.id);

  const [tab, setTab] = useState<TabKey>('resume');
  const [editingLetter, setEditingLetter] = useState(false);
  const [letterDraft, setLetterDraft] = useState<string | null>(null);
  const [answerValues, setAnswerValues] = useState<Map<number, string>>(new Map());
  const [ack, setAck] = useState(false);
  const [result, setResult] = useState<FillResult | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [confirmPrepare, setConfirmPrepare] = useState(false);
  const [running, setRunning] = useState<ActionId | null>(null);

  // While the form is filled (or a Gmail draft waits), main detects the submit confirmation: re-read the
  // application so "Applied" shows up here without a reload.
  const watching = app.status === 'filled';
  useEffect(() => {
    if (!watching) return;
    const t = setInterval(() => {
      call('applications.get', { applicationId: app.id }).then(
        (next) => {
          if (next.application.status !== 'filled') setPrepared((p) => ({ ...p, application: next.application }));
        },
        () => undefined,
      );
    }, 3_000);
    return () => clearInterval(t);
  }, [watching, app.id]);

  const review = useMemo(() => buildReview(prepared, pool.data ?? [], profile.data ?? null), [prepared, pool.data, profile.data]);
  const letterDirty = letterDraft !== null && letterChanged(review.letter, letterDraft);
  const edits = answerEdits(review.answers.rows, answerValues);
  const dirty = letterDirty || edits.length > 0;
  useNavigationGuard(dirty, 'Your edits to this application are not saved yet.');

  const submitted = isSubmitted(app);
  const state = approvalOf(app, previous);
  const blanks = blankRequired(review.answers.rows, answerValues).map((r) => r.label);
  const onError = (e: UiError) => {
    const x = explainMessage(e.message);
    toast({ tone: 'error', message: x.next === 'reload' ? `${e.message} Reload to see it.` : e.message });
    if (x.next === 'reload') void reload();
  };

  async function reload() {
    try {
      setPrepared(await call('applications.get', { applicationId: app.id }));
    } catch {
      // The toast already explains; the stale view stays until the next try.
    }
  }

  const save = useAction(
    async () => {
      const e: ApplicationDraftEdits = {};
      if (letterDirty) e.coverLetter = assembleLetterText(review.letter, letterDraft ?? '');
      if (edits.length > 0) e.answers = edits;
      const next = await call('applications.saveDraft', { applicationId: app.id, edits: e });
      setPrevious(app);
      setPrepared(next);
      setLetterDraft(null);
      setEditingLetter(false);
      setAnswerValues(new Map());
      setAck(false);
      toast(
        app.approvedRevision === app.revision
          ? `Saved as version ${next.application.revision}. Your approval was cleared: review and approve again.`
          : `Saved as version ${next.application.revision}.`,
      );
    },
    { onError },
  );

  const approve = useAction(
    async () => {
      const r = await call('applications.approve', { applicationId: app.id, revision: app.revision });
      setPrepared((p) => ({ ...p, application: { ...p.application, approvedRevision: r.approvedRevision } }));
      toast({ tone: 'success', message: `Version ${r.approvedRevision} approved.` });
    },
    { onError },
  );

  const act = useAction(
    async (id: ActionId) => {
      setRunning(id);
      try {
        if (id === 'mark_applied') {
          const applied = await call('applications.markApplied', { id: app.id });
          setPrepared((p) => ({ ...p, application: applied }));
          pendingCtx.drop(app.id);
          pendingCtx.reload();
          toast({ tone: 'success', message: `Marked as applied.${applied.trackerRowId ? ` Tracker row ${applied.trackerRowId}.` : ''}` });
          return;
        }
        const r = await call('applications.fill', { jobId: app.jobId });
        setResult(r);
        setPrepared((p) => ({ ...p, application: r.application }));
        pendingCtx.reload();
      } finally {
        setRunning(null);
      }
    },
    { onError },
  );

  const pending = pendingCtx.items.find((p) => p.applicationId === app.id) ?? null;
  const confirm = useAction(
    async (yes: boolean) => {
      if (yes) {
        const applied = await call('applications.markApplied', { id: app.id });
        setPrepared((p) => ({ ...p, application: applied }));
        toast({ tone: 'success', message: 'Marked as applied.' });
      } else {
        await call('applications.dismissConfirmation', { applicationId: app.id });
        toast('Okay. It stays filled until you mark it applied.');
      }
      pendingCtx.drop(app.id);
      pendingCtx.reload();
    },
    { onError },
  );

  const busy = save.pending || approve.pending || running !== null;
  const view = approvalView({
    state,
    dirty,
    busy,
    blankRequired: blanks,
    blanksAcknowledged: ack,
    resumeUnusable: !review.resumePdf && app.channel !== 'prepare_only',
  });
  const actions = actionsFor({ application: app, dirty, busy });

  const letterDropped = review.droppedSentences.filter((d) => d.where !== 'answers');
  const answersDropped = review.droppedSentences.filter((d) => d.where === 'answers');

  return (
    <div className="review" data-testid="application-review" data-application-id={app.id} data-revision={app.revision}>
      <header className="review-head">
        <div>
          <p className="review-role" data-testid="review-role">
            {item ? (
              <>
                <span className="review-title">{item.jobTitle}</span> <span className="review-company">at {item.companyName}</span>
              </>
            ) : (
              <span className="review-title">Application {app.id}</span>
            )}
          </p>
          <p className="review-badges">
            <StatusBadge status={app.status} />
            <Badge tone="neutral" icon={app.channel === 'email' ? 'plane' : app.channel === 'ats_form' ? 'doc' : 'external'}>
              {CHANNEL_LABELS[app.channel]}
            </Badge>
          </p>
        </div>
        <div className="review-tools">
          {item ? (
            <Button size="sm" variant="ghost" icon="external" onClick={() => void openExternal(item.jobUrl).catch(() => undefined)}>
              View the posting
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" icon="globe" onClick={() => setPreviewOpen(true)} data-testid="open-ai-preview">
            Preview what is sent to the AI
          </Button>
          {!submitted ? (
            <Button size="sm" variant="ghost" icon="refresh" onClick={() => setConfirmPrepare(true)} disabled={busy}>
              Prepare again
            </Button>
          ) : null}
        </div>
      </header>

      <div className="review-grid">
        <div className="review-main">
          {pool.status === 'error' ? (
            <p className="ledger-warn">
              <Icon name="alert" size={14} /> Your content did not load, so the comparison with your master resume is incomplete. {pool.error?.message}
            </p>
          ) : null}
          <Tabs
            label="Parts of the application"
            active={tab}
            onChange={setTab}
            tabs={[
              { key: 'resume', label: 'Resume', count: review.diff.counts.reworded + review.diff.counts.reverted },
              { key: 'letter', label: 'Cover letter', ...(letterDirty ? { count: 1 } : {}) },
              { key: 'answers', label: 'Answers', count: review.answers.rows.length },
            ]}
          >
            {tab === 'resume' ? (
              <ResumeTab
                diff={review.diff}
                pool={pool.data ?? []}
                resume={prepared.resume}
                atsReport={prepared.atsReport}
                missingSkills={review.missingSkills}
                resumePdf={review.resumePdf}
                failedResumePdf={review.failedResumePdf}
                applicationId={app.id}
              />
            ) : tab === 'letter' ? (
              <LetterTab
                model={review.letter}
                dropped={letterDropped}
                editing={editingLetter}
                draft={letterDraft ?? review.letter.editable}
                onEdit={(on) => {
                  setEditingLetter(on);
                  if (on && letterDraft === null) setLetterDraft(review.letter.editable);
                }}
                onDraftChange={setLetterDraft}
                letterPdf={review.letterPdf}
                locked={submitted || busy}
                applicationId={app.id}
              />
            ) : (
              <AnswersTab
                model={review.answers}
                values={answerValues}
                onChange={(id, v) => setAnswerValues((m) => new Map(m).set(id, v))}
                dropped={answersDropped}
                locked={submitted || busy}
              />
            )}
          </Tabs>
          <p className="review-backstop">
            <Icon name="info" size={13} /> Rozgar checks what the AI writes against your content, but you are the final check. Text you type yourself is
            used as written and is not re-checked.
          </p>
        </div>

        <SignOff
          application={app}
          state={state}
          view={view}
          ack={ack}
          onAck={setAck}
          onApprove={() => void approve.run()}
          approving={approve.pending}
          dirty={dirty}
          saving={save.pending}
          onSave={() => void save.run()}
          onDiscard={() => {
            setLetterDraft(null);
            setEditingLetter(false);
            setAnswerValues(new Map());
          }}
          actions={actions}
          onAction={(id) => {
            if (id === 'open_posting' || id === 'fill' || id === 'gmail_draft' || id === 'mark_applied') void act.run(id);
          }}
          running={running}
          result={result}
          pending={pending && !submitted ? pending : null}
          onConfirmSubmitted={(yes) => void confirm.run(yes)}
          confirming={confirm.pending}
          onShowAnswers={() => setTab('answers')}
        />
      </div>

      <AiPreview applicationId={app.id} open={previewOpen} onClose={() => setPreviewOpen(false)} />
      <ConfirmDialog
        open={confirmPrepare}
        title="Prepare this application again?"
        confirmLabel="Prepare again"
        onCancel={() => setConfirmPrepare(false)}
        onConfirm={() => {
          setConfirmPrepare(false);
          onPrepareAgain(app.jobId);
        }}
      >
        <p>Rozgar tailors the resume, letter and answers again with the AI. Your edits and your approval of this version are replaced.</p>
      </ConfirmDialog>
    </div>
  );
}
