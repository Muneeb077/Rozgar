/**
 * One entry of the content pool (a role, project, school, skill group, ...) with its bullets, and the
 * inline editor. All item text is rendered as React text; `**bold**` becomes a React `<strong>`.
 */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { ContentItem } from '../../../../shared/contracts';
import { Badge, Button, Field, type Tone, type IconName } from '../../ui';
import {
  boldSegments,
  BULLET_PARENTS,
  dateRange,
  isUntrusted,
  itemLabel,
  LIMITS,
  SOURCE_KIND_LABELS,
  type Draft,
  type EditKey,
  type FieldSpec,
  type PoolEntry as Entry,
} from './model';

const SOURCE_LOOK: Record<ContentItem['source']['kind'], { tone: Tone; icon: IconName }> = {
  tex: { tone: 'neutral', icon: 'doc' },
  github: { tone: 'info', icon: 'globe' },
  portfolio: { tone: 'info', icon: 'globe' },
  textfile: { tone: 'info', icon: 'doc' },
  manual: { tone: 'teal', icon: 'user' },
};

export function RichText({ text }: { text: string }) {
  return (
    <>
      {boldSegments(text).map((s, i) => (s.bold ? <strong key={i}>{s.text}</strong> : <span key={i}>{s.text}</span>))}
    </>
  );
}

/** Source, untrusted and locked badges of one item. */
export function ItemBadges({ item, showSource = true }: { item: ContentItem; showSource?: boolean }) {
  const look = SOURCE_LOOK[item.source.kind];
  return (
    <span className="item-badges">
      {showSource ? (
        <Badge tone={look.tone} icon={look.icon} title={item.source.kind === 'manual' ? undefined : `Source: ${item.source.ref}`}>
          {SOURCE_KIND_LABELS[item.source.kind]}
        </Badge>
      ) : null}
      {isUntrusted(item) ? (
        <Badge tone="progress" icon="alert" title="Imported from outside your resume: check the text before you rely on it.">
          Untrusted source
        </Badge>
      ) : null}
      {item.locked ? (
        <Badge tone="good" icon="lock" title="Kept word for word when tailoring, and never overwritten by an import.">
          Locked
        </Badge>
      ) : null}
      {item.pinned ? (
        <Badge tone="good" icon="star" title="On every tailored resume. Rozgar never leaves it out or removes it to fit one page.">
          Always included
        </Badge>
      ) : null}
    </span>
  );
}

const LONG_TEXT = 420;

/** Sections whose entries can be pinned (contact and skills are always on the resume anyway). */
const PINNABLE: ReadonlySet<ContentItem['section']> = new Set(['summary', 'experience', 'project', 'education', 'award']);

function ItemText({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  if (text.trim() === '') return null;
  const long = text.length > LONG_TEXT;
  return (
    <div className="entry-text">
      <p>
        <RichText text={long && !all ? `${text.slice(0, LONG_TEXT).trimEnd()}…` : text} />
      </p>
      {long ? (
        <Button variant="ghost" size="sm" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? 'Show less' : 'Show all'}
        </Button>
      ) : null}
    </div>
  );
}

export interface ItemActions {
  edit: (item: ContentItem) => void;
  toggleLock: (item: ContentItem) => void;
  /** "Always include" on/off (whole entries only). */
  togglePin?: (item: ContentItem) => void;
  remove: (item: ContentItem) => void;
  addBullet: (parent: ContentItem) => void;
  /** Ids with a lock change in flight. */
  busy: ReadonlySet<string>;
}

function ActionButtons({ item, actions, kind }: { item: ContentItem; actions: ItemActions; kind: 'entry' | 'bullet' }) {
  const label = itemLabel(item, 50);
  const what = kind === 'bullet' ? `bullet: ${label}` : label;
  return (
    <div className="item-actions">
      <Button variant="ghost" size="sm" data-edit-for={item.id} aria-label={`Edit ${what}`} onClick={() => actions.edit(item)}>
        Edit
      </Button>
      <Button
        variant="ghost"
        size="sm"
        icon="lock"
        busy={actions.busy.has(item.id)}
        aria-label={`${item.locked ? 'Unlock' : 'Lock'} ${what}`}
        onClick={() => actions.toggleLock(item)}
      >
        {item.locked ? 'Unlock' : 'Lock'}
      </Button>
      {kind === 'entry' && actions.togglePin && PINNABLE.has(item.section) ? (
        <Button
          variant="ghost"
          size="sm"
          icon="star"
          busy={actions.busy.has(item.id)}
          aria-pressed={item.pinned}
          aria-label={`${item.pinned ? 'Stop always including' : 'Always include'} ${what}`}
          onClick={() => actions.togglePin?.(item)}
        >
          {item.pinned ? 'Always included' : 'Always include'}
        </Button>
      ) : null}
      <Button variant="ghost" size="sm" className="item-remove" aria-label={`Remove ${what}`} onClick={() => actions.remove(item)}>
        Remove
      </Button>
    </div>
  );
}

export interface EditorState {
  /** Item being edited, or the parent/section of a new one. */
  target: { kind: 'edit'; item: ContentItem } | { kind: 'new'; section: ContentItem['section']; parent: ContentItem | null };
  specs: FieldSpec[];
  draft: Draft;
  initial: Draft;
  errors: Partial<Record<EditKey, string>>;
}

export function ItemEditor({
  state,
  saving,
  onChange,
  onSave,
  onCancel,
}: {
  state: EditorState;
  saving: boolean;
  onChange: (key: EditKey, value: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const first = useRef<HTMLDivElement>(null);
  useEffect(() => {
    first.current?.querySelector<HTMLElement>('input, textarea')?.focus();
  }, []);
  const { target } = state;
  const isNew = target.kind === 'new';
  const title = isNew ? (target.parent ? `New bullet for ${itemLabel(target.parent, 50)}` : 'New item') : `Edit ${itemLabel(target.item, 50)}`;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSave();
  };
  return (
    <form className="item-editor" onSubmit={submit} aria-label={title} data-testid="item-editor" noValidate>
      <div
        className="editor-grid"
        ref={first}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          }
        }}
      >
        {state.specs.map((s) => (
          <Field
            key={s.key}
            label={s.label}
            hint={s.hint}
            error={state.errors[s.key]}
            className={s.half ? 'editor-half' : 'editor-full'}
          >
            {(p) =>
              s.multiline ? (
                <textarea
                  {...p}
                  className="input textarea editor-textarea"
                  value={state.draft[s.key]}
                  maxLength={LIMITS[s.key]}
                  onChange={(e) => onChange(s.key, e.target.value)}
                />
              ) : (
                <input
                  {...p}
                  className="input"
                  type="text"
                  value={state.draft[s.key]}
                  maxLength={LIMITS[s.key]}
                  onChange={(e) => onChange(s.key, e.target.value)}
                />
              )
            }
          </Field>
        ))}
      </div>
      {!isNew && target.item.source.kind === 'tex' && !target.item.locked ? (
        <p className="field-hint editor-note">
          This item comes from your master resume. Lock it after editing if a later import should not replace your change.
        </p>
      ) : null}
      <div className="editor-actions">
        <Button type="submit" variant="primary" busy={saving}>
          {isNew ? 'Add' : 'Save'}
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function Heading({ item }: { item: ContentItem }) {
  const f = item.fields;
  const dates = dateRange(f);
  if (item.section === 'skills') {
    return (
      <div className="entry-heading">
        <h4 className="entry-title">{f.title?.trim() || 'Skills'}</h4>
      </div>
    );
  }
  const title = f.title?.trim() || (item.section === 'summary' ? 'Summary' : item.section === 'award' ? 'Award' : itemLabel(item, 80));
  const sub = [f.org, f.location].filter((v) => v && v.trim() !== '');
  return (
    <div className="entry-heading">
      <h4 className="entry-title">{title}</h4>
      {sub.length > 0 || dates || f.url ? (
        <p className="entry-sub">
          {sub.length > 0 ? <span>{sub.join(', ')}</span> : null}
          {dates ? <span className="num">{dates}</span> : null}
          {f.url ? <span className="entry-url">{f.url}</span> : null}
        </p>
      ) : null}
    </div>
  );
}

export function PoolEntryView({
  entry,
  actions,
  editor,
  renderEditor,
}: {
  entry: Entry;
  actions: ItemActions;
  /** The open editor, when it belongs to this entry. */
  editor: EditorState | null;
  renderEditor: () => ReactNode;
}) {
  const { item, bullets } = entry;
  const editingThis = editor?.target.kind === 'edit' && editor.target.item.id === item.id;
  const editingBullet = (b: ContentItem) => editor?.target.kind === 'edit' && editor.target.item.id === b.id;
  const addingHere = editor?.target.kind === 'new' && editor.target.parent?.id === item.id;
  const headingText = item.text.trim() === (item.fields.title ?? '').trim() ? '' : item.text;
  return (
    <article className={`entry${item.locked ? ' entry-locked' : ''}`} data-testid={`entry-${item.id}`} aria-label={itemLabel(item, 80)}>
      {editingThis ? (
        renderEditor()
      ) : (
        <>
          <header className="entry-head">
            <Heading item={item} />
            <ItemBadges item={item} />
          </header>
          <ItemText text={headingText} />
          <ActionButtons item={item} actions={actions} kind="entry" />
        </>
      )}
      {bullets.length > 0 || addingHere ? (
        <ul className="bullets" aria-label={`Bullets of ${itemLabel(item, 60)}`}>
          {bullets.map((b) => (
            <li key={b.id} className={`bullet${b.locked ? ' bullet-locked' : ''}`} data-testid={`bullet-${b.id}`}>
              {editingBullet(b) ? (
                renderEditor()
              ) : (
                <>
                  <p className="bullet-text">
                    <RichText text={b.text} />
                  </p>
                  <div className="bullet-side">
                    <ItemBadges item={b} showSource={b.source.kind !== item.source.kind} />
                    <ActionButtons item={b} actions={actions} kind="bullet" />
                  </div>
                </>
              )}
            </li>
          ))}
          {addingHere ? <li className="bullet bullet-new">{renderEditor()}</li> : null}
        </ul>
      ) : null}
      {BULLET_PARENTS.has(item.section) && !addingHere ? (
        <Button variant="ghost" size="sm" className="add-bullet" aria-label={`Add bullet to ${itemLabel(item, 50)}`} onClick={() => actions.addBullet(item)}>
          Add bullet
        </Button>
      ) : null}
    </article>
  );
}
