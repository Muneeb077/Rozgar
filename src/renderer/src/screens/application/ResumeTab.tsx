/**
 * Resume tab: the master resume vs the tailored resume as a ledger. Each row has a word tag in the
 * left gutter (Kept, Reworded, Reverted, Added, Moved, Left out); a reworded bullet quotes its source
 * bullet underneath; a reverted one says why the AI's rewrite was not used. Colour only repeats what
 * the words say.
 */
import { useState } from 'react';
import type { AtsReport, ContentItem, TailoredResume } from '../../../../shared/contracts';
import { Badge, Button, Card, Icon, plural } from '../../ui';
import { OpenPdfButton } from './OpenPdfButton';
import { resumeText, type BulletDiff, type ExplainedIssue, type ItemDiff, type ResumeDiff } from './model';

const TAG: Record<BulletDiff['change'], { word: string; cls: string }> = {
  unchanged: { word: 'Kept', cls: 'tag-kept' },
  reworded: { word: 'Reworded', cls: 'tag-reworded' },
  reverted: { word: 'Reverted', cls: 'tag-reverted' },
  added: { word: 'Added', cls: 'tag-added' },
};

function Tag({ word, cls }: { word: string; cls: string }) {
  return <span className={`ledger-tag ${cls}`}>{word}</span>;
}

function BulletRow({ b }: { b: BulletDiff }) {
  const t = TAG[b.change];
  return (
    <li className={`ledger-row row-${b.change}`}>
      <span className="ledger-gutter">
        <Tag {...t} />
        {b.moved ? <Tag word="Moved" cls="tag-moved" /> : null}
      </span>
      <div className="ledger-text">
        <p className="ledger-line">{b.text}</p>
        {b.change === 'reworded' && b.source ? (
          <p className="ledger-source">
            <span className="ledger-source-label">Your original:</span> {b.source.text}
          </p>
        ) : null}
        {b.change === 'reworded' && !b.source ? <p className="ledger-warn">The source bullet is no longer in your content.</p> : null}
        {b.change === 'added' && b.source ? <p className="ledger-source">From your content ({b.source.origin}); not on your master resume.</p> : null}
        {b.reverted.map((r, i) => (
          <div key={i} className="ledger-reverted">
            <p>
              <span className="ledger-source-label">The AI suggested:</span> {r.issue.text}
            </p>
            <p>
              {r.reason} {r.outcome}
            </p>
          </div>
        ))}
      </div>
    </li>
  );
}

function ItemBlock({ item, summary }: { item: ItemDiff; summary: boolean }) {
  return (
    <li className="ledger-item" data-testid={`diff-item-${item.itemId}`}>
      {!summary ? (
        <div className="ledger-head">
          <span className="ledger-gutter">
            {item.status === 'added' ? <Tag word="Added" cls="tag-added" /> : null}
            {item.status === 'unknown' ? <Tag word="Unknown" cls="tag-reverted" /> : null}
            {item.moved ? <Tag word="Moved" cls="tag-moved" /> : null}
          </span>
          <div className="ledger-heading">
            <span className="ledger-title">{item.heading.label}</span>
            {[item.heading.location, item.heading.dates].filter(Boolean).length > 0 ? (
              <span className="ledger-meta">{[item.heading.location, item.heading.dates].filter(Boolean).join(', ')}</span>
            ) : null}
            {item.locked ? (
              <Badge tone="neutral" icon="lock">
                Locked: kept word for word
              </Badge>
            ) : null}
          </div>
        </div>
      ) : null}
      <ul className="ledger-rows">
        {item.bullets.map((b, i) => (
          <BulletRow key={`${b.source?.id ?? 'x'}-${i}`} b={b} />
        ))}
        {item.removed.map((r) => (
          <li key={r.id} className="ledger-row row-removed">
            <span className="ledger-gutter">
              <Tag word="Left out" cls="tag-removed" />
            </span>
            <div className="ledger-text">
              <p className="ledger-line">
                <del>{r.text}</del>
              </p>
            </div>
          </li>
        ))}
      </ul>
    </li>
  );
}

function IssueList({ title, issues, testId }: { title: string; issues: readonly ExplainedIssue[]; testId: string }) {
  if (issues.length === 0) return null;
  return (
    <div className="issue-list" data-testid={testId}>
      <h4 className="sub-title">{title}</h4>
      <ul>
        {issues.map((e, i) => (
          <li key={i}>
            <p className="issue-text">“{e.issue.text}”</p>
            <p className="issue-why">
              {e.reason} {e.outcome}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function AtsChecks({ report }: { report: AtsReport }) {
  return (
    <div data-testid="ats-report">
      <p className="ats-summary">
        {report.passed ? (
          <Badge tone="good" icon="check">
            ATS check passed
          </Badge>
        ) : (
          <Badge tone="danger" icon="x">
            ATS check failed
          </Badge>
        )}{' '}
        {report.pageCount > 0 ? plural(report.pageCount, 'page') : 'No PDF'}
      </p>
      <table className="ats-table">
        <caption className="visually-hidden">ATS checks</caption>
        <thead>
          <tr>
            <th scope="col">Check</th>
            <th scope="col">Result</th>
            <th scope="col">Detail</th>
          </tr>
        </thead>
        <tbody>
          {report.checks.map((c) => (
            <tr key={c.name}>
              <th scope="row">{c.name}</th>
              <td>
                <span className={c.passed ? 'ats-pass' : 'ats-fail'}>
                  <Icon name={c.passed ? 'check' : 'x'} size={13} /> {c.passed ? 'Pass' : 'Fail'}
                </span>
              </td>
              <td className="ats-detail">{c.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ResumeTab({
  diff,
  pool,
  resume,
  atsReport,
  missingSkills,
  resumePdf,
  failedResumePdf = false,
  applicationId,
}: {
  diff: ResumeDiff;
  pool: readonly ContentItem[];
  resume: TailoredResume;
  atsReport: AtsReport;
  missingSkills: readonly string[];
  resumePdf: boolean;
  /** B3-09: the PDF that failed the ATS check exists; it can be opened for viewing, never uploaded. */
  failedResumePdf?: boolean;
  applicationId: number;
}) {
  const [showText, setShowText] = useState(false);
  const c = diff.counts;
  return (
    <div className="resume-tab" data-testid="resume-diff">
      <p className="diff-counts" aria-label="Changes compared with your master resume">
        <span>{plural(c.reworded, 'bullet')} reworded</span>
        <span>{c.reverted} reverted to your wording</span>
        <span>{c.added} added from your content</span>
        <span>{c.removed} left out</span>
        <span>{c.moved} moved</span>
      </p>
      <p className="tab-intro">
        Every line is compared with your master resume. Rozgar only rewords what you wrote and checks each rewrite against its source; read the
        reworded lines against your original.
      </p>

      {diff.sections.map((s) => (
        <section key={s.section} className="ledger-section" aria-labelledby={`sec-${s.section}`}>
          <h3 className="ledger-section-title" id={`sec-${s.section}`}>
            {s.label}
          </h3>
          <ul className="ledger-items">
            {s.items.map((it) => (
              <ItemBlock key={it.itemId} item={it} summary={s.section === 'summary'} />
            ))}
            {s.removedItems.map((r) => (
              <li key={r.itemId} className="ledger-item">
                <div className="ledger-head row-removed">
                  <span className="ledger-gutter">
                    <Tag word="Left out" cls="tag-removed" />
                  </span>
                  <div className="ledger-heading">
                    <del className="ledger-title">{r.heading.label}</del>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}

      <section className="ledger-section" aria-labelledby="sec-skills">
        <h3 className="ledger-section-title" id="sec-skills">
          Skills
        </h3>
        <ul className="skill-ledger">
          {diff.skills.skills.map((s) => (
            <li key={s.skill} className={`skill-cell skill-${s.change}`}>
              {s.skill}
              {s.change === 'added' ? <span className="skill-note"> (added)</span> : null}
              {s.moved ? <span className="skill-note"> (moved)</span> : null}
            </li>
          ))}
          {diff.skills.removed.map((s) => (
            <li key={s} className="skill-cell skill-removed">
              <del>{s}</del>
              <span className="skill-note"> (left out)</span>
            </li>
          ))}
        </ul>
        <IssueList title="Skills the AI picked that are not in your content (not added)" issues={diff.skills.rejected} testId="rejected-skills" />
        {missingSkills.length > 0 ? (
          <p className="missing-skills" data-testid="missing-skills">
            <span className="ledger-source-label">The posting asks for skills you do not list:</span> {missingSkills.join(', ')}. Rozgar did not
            add them. Add them to your content only if they are true.
          </p>
        ) : null}
      </section>

      <IssueList title="Other parts of the AI's resume draft Rozgar did not use" issues={diff.otherIssues} testId="resume-issues" />

      <Card title="ATS check and PDF" className="ats-card">
        {!resumePdf && failedResumePdf ? (
          <p className="ledger-warn" data-testid="resume-pdf-failed">
            <Icon name="alert" size={14} /> <strong>Failed ATS check — not used.</strong> You can open this PDF to see why it failed, but Rozgar
            never uploads it. Prepare again after fixing the failed check.
          </p>
        ) : !resumePdf ? (
          <p className="ledger-warn">
            <Icon name="alert" size={14} /> No resume PDF was stored for this version, so nothing can be uploaded. Prepare again after fixing the
            failed check.
          </p>
        ) : null}
        <AtsChecks report={atsReport} />
        <div className="pdf-actions">
          {resumePdf ? (
            <OpenPdfButton applicationId={applicationId} kind="resume_pdf" />
          ) : failedResumePdf ? (
            <OpenPdfButton applicationId={applicationId} kind="resume_pdf" failedAts />
          ) : null}
          <Button size="sm" variant="ghost" onClick={() => setShowText((v) => !v)} aria-expanded={showText}>
            {showText ? 'Hide the plain-text view' : 'Show the resume as plain text'}
          </Button>
        </div>
        {showText ? (
          <pre className="resume-text" data-testid="resume-text" tabIndex={0}>
            {resumeText(pool, resume)}
          </pre>
        ) : null}
      </Card>
    </div>
  );
}
