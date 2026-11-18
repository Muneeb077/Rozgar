/**
 * Content screen (SYSTEM_DESIGN §5.1, M3-3): import the master resume and supplementary sources, then
 * browse and curate the content pool (edit, add, remove, lock). Locked items are kept word for word
 * by tailoring and never overwritten by an import.
 */
import { useCallback, useMemo, useState } from 'react';
import type { ContentItem, ContentItemPatch, SourceRefKind } from '../../../../shared/contracts';
import {
  Button,
  call,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  keysOf,
  plural,
  Screen,
  Select,
  Spinner,
  Tabs,
  TextInput,
  useAction,
  useIpc,
  useNavigationGuard,
  useToast,
  type UiError,
} from '../../ui';
import { MasterResumeCard, SupplementaryCard, type ImportOutcome } from './ImportPanel';
import { ItemEditor, PoolEntryView, type EditorState, type ItemActions } from './PoolEntry';
import {
  bestTabFor,
  draftOf,
  draftToValues,
  entriesFor,
  fieldsFor,
  issueKey,
  itemLabel,
  sameDraft,
  SOURCE_KIND_LABELS,
  TAB_LABELS,
  TAB_NEW,
  tabCounts,
  validateDraft,
  type EditKey,
  type PoolTab,
} from './model';
import './content.css';

type SourceFilter = SourceRefKind | 'all';
const SOURCE_OPTIONS: { value: SourceFilter; label: string }[] = [
  { value: 'all', label: 'All sources' },
  ...keysOf(SOURCE_KIND_LABELS).map((k) => ({ value: k, label: SOURCE_KIND_LABELS[k] })),
];
const TABS = keysOf(TAB_LABELS);

/** Moves focus to an element once React has rendered it. */
const focusLater = (selector: string) =>
  setTimeout(() => {
    const el = document.querySelector<HTMLElement>(selector);
    el?.focus();
  }, 0);

export function ContentScreen() {
  const toast = useToast();
  const pool = useIpc(() => call('content.list'), []);
  const { reload, setData } = pool;
  const items = useMemo(() => pool.data ?? [], [pool.data]);
  const [tab, setTab] = useState<PoolTab>('experience');
  const [source, setSource] = useState<SourceFilter>('all');
  const [query, setQuery] = useState('');
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [removing, setRemoving] = useState<ContentItem | null>(null);
  const [lockBusy, setLockBusy] = useState<ReadonlySet<string>>(new Set());

  const dirty = editor !== null && !sameDraft(editor.draft, editor.initial);
  useNavigationGuard(dirty, 'The item you are editing has changes that are not saved yet.');

  const onError = useCallback((e: UiError) => toast({ tone: 'error', message: e.message }), [toast]);
  const replace = useCallback((next: ContentItem) => setData((d) => d?.map((i) => (i.id === next.id ? next : i))), [setData]);

  /** Only one editor at a time: an unsaved one must be saved or cancelled first. */
  const open = (next: EditorState) => {
    if (dirty) {
      toast({ tone: 'info', message: 'Save or cancel the item you are editing first.' });
      focusLater('[data-testid="item-editor"] input, [data-testid="item-editor"] textarea');
      return;
    }
    setEditor(next);
  };
  const startEdit = (item: ContentItem) => {
    const specs = fieldsFor(item.section, item.parentId !== null);
    const draft = draftOf(item);
    open({ target: { kind: 'edit', item }, specs, draft, initial: draft, errors: {} });
  };
  const startNew = (section: ContentItem['section'], parent: ContentItem | null) => {
    const sec = parent ? (parent.section === 'education' ? 'award' : parent.section) : section;
    const specs = fieldsFor(sec, parent !== null);
    const draft = draftOf(null);
    open({ target: { kind: 'new', section: sec, parent }, specs, draft, initial: draft, errors: {} });
  };
  const closeEditor = (focusId: string | null) => {
    setEditor(null);
    if (focusId) focusLater(`[data-edit-for="${CSS.escape(focusId)}"]`);
  };

  const save = useAction(
    async (state: EditorState) => {
      const errors = validateDraft(state.draft, state.specs);
      if (Object.keys(errors).length > 0) {
        setEditor((e) => e && { ...e, errors });
        return;
      }
      if (state.target.kind === 'edit') {
        const { item } = state.target;
        const values = draftToValues(state.draft, state.specs, item.fields, item.text);
        const patch: ContentItemPatch = { id: item.id, text: values.text, fields: values.fields };
        replace(await call('content.update', patch));
        toast({ tone: 'success', message: 'Saved.' });
        closeEditor(item.id);
      } else {
        const { section, parent } = state.target;
        const values = draftToValues(state.draft, state.specs);
        const created = await call('content.create', { section, parentId: parent?.id ?? null, text: values.text, fields: values.fields, locked: false });
        setData((d) => d && [...d, created]);
        toast({ tone: 'success', message: parent ? 'Bullet added.' : 'Item added.' });
        closeEditor(created.id);
      }
    },
    {
      onError: (e) => {
        const errors: Partial<Record<EditKey, string>> = {};
        for (const issue of e.issues) {
          const key = issueKey(issue.path);
          if (key) errors[key] = issue.message;
        }
        if (Object.keys(errors).length > 0) setEditor((s) => s && { ...s, errors });
        else onError(e);
      },
    },
  );

  const toggleLock = useAction(
    async (item: ContentItem) => {
      setLockBusy((s) => new Set(s).add(item.id));
      try {
        const next = await call('content.update', { id: item.id, locked: !item.locked });
        replace(next);
        toast({ tone: 'success', message: next.locked ? `Locked: ${itemLabel(next)}` : `Unlocked: ${itemLabel(next)}` });
      } finally {
        setLockBusy((s) => {
          const n = new Set(s);
          n.delete(item.id);
          return n;
        });
      }
    },
    { onError },
  );

  const togglePin = useAction(
    async (item: ContentItem) => {
      setLockBusy((s) => new Set(s).add(item.id));
      try {
        const next = await call('content.update', { id: item.id, pinned: !item.pinned });
        replace(next);
        toast({ tone: 'success', message: next.pinned ? `Always included: ${itemLabel(next)}` : `No longer always included: ${itemLabel(next)}` });
      } finally {
        setLockBusy((s) => {
          const n = new Set(s);
          n.delete(item.id);
          return n;
        });
      }
    },
    { onError },
  );

  const remove = useAction(
    async (item: ContentItem) => {
      await call('content.remove', { id: item.id });
      setData((d) => d?.filter((i) => i.id !== item.id && i.parentId !== item.id));
      setRemoving(null);
      toast({ tone: 'success', message: `Removed: ${itemLabel(item)}` });
      focusLater('#screen-title');
    },
    {
      onError: (e) => {
        setRemoving(null);
        onError(e);
      },
    },
  );

  const actions: ItemActions = {
    edit: startEdit,
    toggleLock: (item) => void toggleLock.run(item),
    togglePin: (item) => void togglePin.run(item),
    remove: (item) => setRemoving(item),
    addBullet: (parent) => startNew(parent.section, parent),
    busy: lockBusy,
  };

  const onImported = (outcome: ImportOutcome) => {
    reload();
    const { added, updated } = outcome.result;
    toast({ tone: 'success', message: `${outcome.what} imported: ${added} added, ${updated} updated.` });
  };
  const showSource = (kind: SourceRefKind) => {
    setSource(kind);
    setQuery('');
    const best = bestTabFor(items, kind);
    if (best) setTab(best);
    focusLater('#pool-title');
  };

  const counts = useMemo(() => tabCounts(items, source, query), [items, source, query]);
  const entries = useMemo(() => entriesFor(items, tab, source, query), [items, tab, source, query]);
  const removingBullets = removing ? items.filter((i) => i.parentId === removing.id).length : 0;
  const addingTop = editor?.target.kind === 'new' && editor.target.parent === null;

  const renderEditor = () =>
    editor ? (
      <ItemEditor
        state={editor}
        saving={save.pending}
        onChange={(key, value) => setEditor((e) => e && { ...e, draft: { ...e.draft, [key]: value }, errors: { ...e.errors, [key]: undefined } })}
        onSave={() => void save.run(editor)}
        onCancel={() => closeEditor(editor.target.kind === 'edit' ? editor.target.item.id : null)}
      />
    ) : null;

  let body;
  if (pool.status === 'loading') {
    body = (
      <div className="loading-block">
        <Spinner label="Loading your content" />
      </div>
    );
  } else if (pool.status === 'error' && !pool.data) {
    body = <ErrorState error={pool.error!} onRetry={reload} title="Your content did not load" />;
  } else {
    body = (
      <>
        <div className="import-grid">
          <MasterResumeCard items={items} onImported={onImported} onShowSource={showSource} />
          <SupplementaryCard onImported={onImported} onShowSource={showSource} />
        </div>

        <section className="pool" aria-labelledby="pool-title" data-testid="content-pool">
          <header className="pool-head">
            <div>
              <h3 className="pool-title" id="pool-title" tabIndex={-1}>
                Content pool
              </h3>
              <p className="pool-desc">
                {plural(items.length, 'item')}. Tailoring picks from these and never invents new ones. Lock an item to keep it word for word.
              </p>
            </div>
            <div className="pool-filters" role="group" aria-label="Filter the pool">
              <Select label="Source" value={source} options={SOURCE_OPTIONS} onChange={setSource} />
              <TextInput label="Find" type="search" value={query} maxLength={200} placeholder="Words in any item" onChange={(e) => setQuery(e.target.value)} />
            </div>
          </header>
          {items.length === 0 ? (
            <EmptyState title="Your content pool is empty." icon="doc">
              <p>Import your master resume above. You can also add items yourself from each tab.</p>
            </EmptyState>
          ) : null}
          <Tabs label="Sections" tabs={TABS.map((k) => ({ key: k, label: TAB_LABELS[k], count: counts[k] }))} active={tab} onChange={setTab}>
            <div className="pool-tab-actions">
              <Button size="sm" icon="doc" onClick={() => startNew(TAB_NEW[tab].section, null)} disabled={addingTop}>
                {TAB_NEW[tab].label}
              </Button>
              {source !== 'all' || query !== '' ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setSource('all');
                    setQuery('');
                  }}
                >
                  Show everything
                </Button>
              ) : null}
            </div>
            {addingTop ? <div className="entry entry-new">{renderEditor()}</div> : null}
            {entries.length === 0 && !addingTop ? (
              <p className="pool-empty">
                {source !== 'all' || query !== '' ? `Nothing in ${TAB_LABELS[tab].toLowerCase()} matches the filter.` : `No ${TAB_LABELS[tab].toLowerCase()} yet.`}
              </p>
            ) : (
              <div className="entries">
                {entries.map((e) => (
                  <PoolEntryView key={e.item.id} entry={e} actions={actions} editor={editor} renderEditor={renderEditor} />
                ))}
              </div>
            )}
          </Tabs>
        </section>
      </>
    );
  }

  return (
    <Screen
      title="Content"
      testId="content-screen"
      description="Everything Rozgar may put in a resume or cover letter: your master resume, plus projects from GitHub, your portfolio or notes."
    >
      {body}
      <ConfirmDialog
        open={removing !== null}
        title={removing ? `Remove ${itemLabel(removing, 50)}?` : 'Remove item?'}
        confirmLabel="Remove"
        confirmVariant="danger"
        busy={remove.pending}
        onConfirm={() => removing && void remove.run(removing)}
        onCancel={() => {
          const id = removing?.id;
          setRemoving(null);
          if (id) focusLater(`[data-edit-for="${CSS.escape(id)}"]`);
        }}
      >
        <p>
          {removingBullets > 0 ? `Its ${plural(removingBullets, 'bullet')} go with it. ` : ''}
          {removing?.source.kind === 'tex'
            ? 'It comes back the next time you import your master resume.'
            : removing && removing.source.kind !== 'manual'
              ? `It comes back the next time you import from ${SOURCE_KIND_LABELS[removing.source.kind]}.`
              : 'This cannot be undone.'}
        </p>
      </ConfirmDialog>
    </Screen>
  );
}
