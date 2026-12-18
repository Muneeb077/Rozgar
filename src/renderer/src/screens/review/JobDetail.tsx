/**
 * The selected job: facts, score with matched / missing skills, flags (French, closed), actions, and
 * the description as plain paragraphs (never HTML: `descriptionParagraphs` reduces source HTML to text).
 */
import { useMemo } from 'react';
import type { ReviewItem } from '../../../../shared/contracts';
import {
  Badge,
  Button,
  Chip,
  descriptionParagraphs,
  Facts,
  formatDate,
  LEVEL_LABELS,
  REMOTE_LABELS,
  ScoreMeter,
  SOURCE_LABELS,
} from '../../ui';

export function locationText(job: ReviewItem['job']): string {
  const place = [job.city, job.province].filter(Boolean).join(', ');
  return place || job.location || (job.remote === 'remote_ca' ? 'Canada' : 'Location not stated');
}

export interface JobDetailProps {
  item: ReviewItem;
  onPrepare: () => void;
  onSkip: () => void;
  onOpenPosting: () => void;
  /** Clears a skipped job from the Skipped view; the button only shows for skipped jobs. */
  onRemove?: () => void;
  skipping: boolean;
  opening: boolean;
  removing?: boolean;
}

export function JobDetail({ item, onPrepare, onSkip, onOpenPosting, onRemove, skipping, opening, removing = false }: JobDetailProps) {
  const { job, match } = item;
  const paragraphs = useMemo(() => descriptionParagraphs(job.description), [job.description]);
  // B2-04: the board stopped listing it for two successful runs (it may have been filled or pulled).
  const closed = job.reviewState === 'closed';
  const skipped = job.reviewState === 'skipped';
  const applied = job.reviewState === 'applied';

  return (
    <article className="job-detail" aria-labelledby="job-detail-title" data-testid="job-detail">
      <header className="job-head">
        <p className="job-company">{job.companyName}</p>
        <h3 id="job-detail-title" className="job-title">
          {job.title}
        </h3>
        <div className="job-flags">
          {job.lang === 'fr' ? (
            <Badge tone="progress" icon="flag" title="This posting is in French. Rozgar writes English applications.">
              French posting
            </Badge>
          ) : null}
          {closed ? (
            <Badge tone="neutral" icon="lock" title="The board no longer lists this posting.">
              Posting may be closed
            </Badge>
          ) : null}
          {skipped ? <Badge tone="neutral" icon="skip">Skipped</Badge> : null}
          {applied ? <Badge tone="good" icon="plane">Applied</Badge> : null}
          {job.applyEmail && !job.applyUrl ? <Badge tone="info" icon="plane">Apply by email</Badge> : null}
        </div>
      </header>

      <div className="job-actions">
        <Button variant="primary" icon="play" onClick={onPrepare} disabled={applied}>
          Prepare application
        </Button>
        {skipped && onRemove ? (
          <Button icon="x" onClick={onRemove} busy={removing} data-testid="job-remove">
            Remove
          </Button>
        ) : (
          <Button icon="skip" onClick={onSkip} busy={skipping} disabled={skipped || applied}>
            Skip
          </Button>
        )}
        <Button variant="ghost" icon="external" onClick={onOpenPosting} busy={opening}>
          Open posting
        </Button>
      </div>
      <p className="job-actions-note">Prepare tailors your resume and cover letter for review. Nothing is sent or submitted.</p>

      <section className="job-match" aria-labelledby="job-match-title">
        <h4 id="job-match-title" className="section-title">
          Match
        </h4>
        <ScoreMeter score={match?.score ?? null} />
        {match ? (
          <div className="skills">
            {match.matchedSkills.length > 0 ? (
              <div className="skill-group">
                <p className="skill-label">In your resume</p>
                <ul className="chips" aria-label="Skills in your resume">
                  {match.matchedSkills.map((s) => (
                    <li key={s}>
                      <Chip kind="matched">{s}</Chip>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {match.missingSkills.length > 0 ? (
              <div className="skill-group">
                <p className="skill-label">Asked for, not in your resume</p>
                <ul className="chips" aria-label="Skills not in your resume">
                  {match.missingSkills.map((s) => (
                    <li key={s}>
                      <Chip kind="missing">{s}</Chip>
                    </li>
                  ))}
                </ul>
                <p className="skill-note">Rozgar never adds these to your resume. Add them in Content only if you really have them.</p>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="muted">Not scored yet. Scores appear after the next discovery run.</p>
        )}
      </section>

      <Facts
        items={[
          { label: 'Location', value: locationText(job) },
          { label: 'Work mode', value: REMOTE_LABELS[job.remote] },
          { label: 'Level', value: LEVEL_LABELS[job.level] },
          { label: 'Source', value: SOURCE_LABELS[job.source] },
          { label: 'Posted', value: job.postedAt ? formatDate(job.postedAt) : `Found ${formatDate(job.discoveredAt)}` },
        ]}
      />

      <section className="job-desc" aria-labelledby="job-desc-title">
        <h4 id="job-desc-title" className="section-title">
          Description
        </h4>
        <div className="prose" data-testid="job-description">
          {paragraphs.length === 0 ? <p className="muted">The posting has no description.</p> : paragraphs.map((p, i) => <p key={i}>{p}</p>)}
        </div>
      </section>
    </article>
  );
}
