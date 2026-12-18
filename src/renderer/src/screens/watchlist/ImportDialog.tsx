/**
 * The import preview (M5-4 §4): what the picked spreadsheet would add, the rows that need the user's
 * review ("include anyway", per row and per reason) and the "Not verified" rows (off unless the user
 * turns them on). Import sends only the token, the ticked row ids and `includeOff`; Cancel discards.
 * Spreadsheet text (names, links) renders as plain React text; links here are never opened.
 */
import { useMemo, useState } from 'react';
import type { ImportPreview, ImportReviewRow, WatchlistImportResult } from '../../../../shared/contracts';
import { Button, call, Checkbox, Dialog, ErrorState, plural, PROVINCE_LABELS, useAction, type UiError } from '../../ui';
import { ATS_LABELS, boardTotal, groupReviewRows, POLLED_ATS_LIST, REASON_SHORT, REASON_TEXT, type ReviewGroup } from './model';
import { VirtualList } from './VirtualList';

const ROW_HEIGHT = 34;
const LIST_HEIGHT = 238;

export interface ImportDialogProps {
  preview: ImportPreview;
  onCancel: () => void;
  onImported: (result: WatchlistImportResult) => void;
}

export function ImportDialog({ preview, onCancel, onImported }: ImportDialogProps) {
  const [included, setIncluded] = useState<ReadonlySet<number>>(() => new Set());
  const [includeOff, setIncludeOff] = useState(false);
  const groups = useMemo(() => groupReviewRows(preview.reviewRows), [preview.reviewRows]);
  const commit = useAction(async () => {
    const includeRowIds = preview.reviewRows.filter((r) => included.has(r.rowId)).map((r) => r.rowId);
    return call('watchlist.importCommit', { token: preview.token, includeRowIds, includeOff });
  });

  const toggle = (ids: readonly number[], on: boolean) =>
    setIncluded((cur) => {
      const next = new Set(cur);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const { counts } = preview;
  const boards = boardTotal(counts.board);
  const boardParts = POLLED_ATS_LIST.filter((a) => (counts.board[a] ?? 0) > 0).map((a) => `${ATS_LABELS[a]} ${counts.board[a]}`);
  const hiddenReview = Math.max(0, counts.needsReview - preview.reviewRows.length);

  return (
    <Dialog
      open
      title="Import companies"
      onClose={() => {
        if (!commit.pending) onCancel();
      }}
      footer={
        <>
          <Button onClick={onCancel} disabled={commit.pending}>
            Cancel
          </Button>
          <Button
            variant="primary"
            icon="check"
            busy={commit.pending}
            onClick={() =>
              void commit.run().then((result) => {
                if (result) onImported(result);
              })
            }
            data-testid="import-commit"
          >
            Import
          </Button>
        </>
      }
    >
      <div className="wl-import" data-testid="import-preview">
        <p className="wl-import-file">
          <strong>{preview.fileName}</strong>: {plural(preview.totalRows, 'row')}, {plural(preview.distinctLinks, 'distinct link')}.
          {preview.sheetsRead.length > 0 ? <> Sheets read: {preview.sheetsRead.join(', ')}.</> : null}
        </p>

        <dl className="wl-import-counts" data-testid="import-counts">
          <div>
            <dt>Job boards Rozgar will read</dt>
            <dd>
              <span className="num">{boards}</span>
              {boardParts.length > 0 ? <span className="wl-import-sub">{boardParts.join(' · ')}</span> : null}
            </dd>
          </div>
          <div>
            <dt>Careers pages Rozgar will watch for changes</dt>
            <dd className="num">{counts.page}</dd>
          </div>
          <div>
            <dt>Already in Rozgar (will be updated)</dt>
            <dd className="num">{counts.alreadyKnown}</dd>
          </div>
          <div>
            <dt>Duplicates merged</dt>
            <dd className="num">{counts.duplicates}</dd>
          </div>
        </dl>

        {counts.needsReview > 0 ? (
          <section className="wl-import-section" aria-labelledby="wl-review-title" data-testid="import-review">
            <h3 className="wl-import-title" id="wl-review-title">
              Needs your review: {counts.needsReview}
            </h3>
            <p className="wl-import-note">
              These rows are left out unless you tick them. A ticked row is watched as a careers page.
              {hiddenReview > 0 ? ` Only the first ${preview.reviewRows.length} are listed; the other ${hiddenReview} are left out.` : ''}
            </p>
            {groups.map((g) => (
              <ReviewGroupBlock key={g.reason} group={g} included={included} onToggle={toggle} />
            ))}
          </section>
        ) : null}

        {preview.offRows > 0 ? (
          <section className="wl-import-section" aria-labelledby="wl-off-title" data-testid="import-off">
            <h3 className="wl-import-title" id="wl-off-title">
              Not verified (off): {preview.offRows}
            </h3>
            <p className="wl-import-note">The spreadsheet marks these links as not verified. They are added switched off; you can turn any of them on later.</p>
            {preview.offSample.length > 0 ? (
              <details className="wl-import-sample">
                <summary>Show {preview.offSample.length < preview.offRows ? `the first ${preview.offSample.length}` : 'them'}</summary>
                <ul>
                  {preview.offSample.map((r) => (
                    <li key={r.rowId}>
                      {r.name}
                      {r.url ? <span className="wl-import-url"> {r.url}</span> : null}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            <Checkbox label="Turn these on too" checked={includeOff} onChange={setIncludeOff} />
          </section>
        ) : null}

        {commit.error ? <ImportError error={commit.error} /> : null}
      </div>
    </Dialog>
  );
}

function ImportError({ error }: { error: UiError }) {
  return <ErrorState error={error} title="Nothing was imported" />;
}

function ReviewGroupBlock({ group, included, onToggle }: { group: ReviewGroup; included: ReadonlySet<number>; onToggle: (ids: readonly number[], on: boolean) => void }) {
  const ids = group.rows.map((r) => r.rowId);
  const ticked = ids.filter((id) => included.has(id)).length;
  const all = ticked === ids.length;
  const title = REASON_SHORT[group.reason];
  return (
    <div className="wl-review-group" data-testid={`review-group-${group.reason}`}>
      <div className="wl-review-head">
        <div>
          <p className="wl-review-title">
            {title} <span className="muted">({group.rows.length})</span>
          </p>
          <p className="wl-review-why">{REASON_TEXT[group.reason]}</p>
        </div>
        <SelectAll label={`Include all ${group.rows.length}: ${title}`} checked={all} mixed={ticked > 0 && !all} onChange={(on) => onToggle(ids, on)} />
      </div>
      <VirtualList
        items={group.rows}
        rowHeight={ROW_HEIGHT}
        maxHeight={LIST_HEIGHT}
        itemKey={(r) => r.rowId}
        label={`Rows: ${title}`}
        className="wl-review-list"
        renderItem={(r) => <ReviewRow row={r} checked={included.has(r.rowId)} onChange={(on) => onToggle([r.rowId], on)} />}
      />
    </div>
  );
}

function SelectAll({ label, checked, mixed, onChange }: { label: string; checked: boolean; mixed: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="wl-select-all">
      <input
        type="checkbox"
        checked={checked}
        ref={(el) => {
          if (el) el.indeterminate = mixed;
        }}
        onChange={(e) => onChange(e.target.checked)}
        aria-label={label}
      />
      <span aria-hidden="true">Include all</span>
    </label>
  );
}

function ReviewRow({ row, checked, onChange }: { row: ImportReviewRow; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="wl-review-row">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-label={`Include ${row.name} anyway`} />
      <span className="wl-review-name">{row.name}</span>
      {row.province ? <span className="wl-review-prov" title={PROVINCE_LABELS[row.province]}>{row.province}</span> : null}
      <span className="wl-review-url" title={row.url ?? undefined}>
        {row.url ?? 'No link'}
      </span>
    </label>
  );
}
