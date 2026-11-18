/**
 * A dense data table. With `onSelect`, each row's first column renders as a button: Tab reaches the
 * table once (roving tabindex), ArrowUp / ArrowDown / Home / End move between rows and select them,
 * Enter / Space select. The selected row carries `aria-current="true"` on its button and a visible
 * highlight with a left rule (not colour alone).
 */
import { useRef, type KeyboardEvent, type ReactNode } from 'react';

export interface Column<R> {
  key: string;
  header: ReactNode;
  render: (row: R) => ReactNode;
  /** CSS width (e.g. "72px", "30%"). */
  width?: string;
  align?: 'start' | 'end' | 'center';
  /** Header visually hidden (still read by screen readers). */
  hideHeader?: boolean;
}

export interface TableProps<R> {
  /** Accessible name of the table (rendered as a visually hidden caption unless `showCaption`). */
  caption: string;
  showCaption?: boolean;
  columns: readonly Column<R>[];
  rows: readonly R[];
  rowKey: (row: R) => string | number;
  /** Text of the button in the first column when `onSelect` is set (the row's accessible name). */
  rowLabel?: (row: R) => string;
  selectedKey?: string | number | null;
  onSelect?: (row: R) => void;
  /** Attributes for e2e and styling. */
  testId?: string;
  className?: string;
}

export function Table<R>({ caption, showCaption, columns, rows, rowKey, rowLabel, selectedKey, onSelect, testId, className }: TableProps<R>) {
  const body = useRef<HTMLTableSectionElement>(null);
  const selectable = onSelect !== undefined;
  const selectedIndex = rows.findIndex((r) => rowKey(r) === selectedKey);
  const tabIndexRow = selectedIndex >= 0 ? selectedIndex : 0;

  const focusRow = (index: number) => {
    const row = rows[index];
    if (!row || !onSelect) return;
    onSelect(row);
    const buttons = body.current?.querySelectorAll<HTMLButtonElement>('button.row-select');
    buttons?.[index]?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next =
      e.key === 'ArrowDown' ? index + 1 : e.key === 'ArrowUp' ? index - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    focusRow(Math.max(0, Math.min(rows.length - 1, next)));
  };

  return (
    <div className={['table-wrap', className ?? ''].filter(Boolean).join(' ')}>
      <table className={selectable ? 'table table-selectable' : 'table'} data-testid={testId}>
        <caption className={showCaption ? 'table-caption' : 'visually-hidden'}>{caption}</caption>
        <colgroup>
          {columns.map((c) => (
            <col key={c.key} style={c.width ? { width: c.width } : undefined} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={`align-${c.align ?? 'start'}`}>
                {c.hideHeader ? <span className="visually-hidden">{c.header}</span> : c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody ref={body}>
          {rows.map((row, index) => {
            const key = rowKey(row);
            const selected = key === selectedKey;
            return (
              <tr key={key} className={selected ? 'row-selected' : undefined} data-row-key={key} onClick={selectable ? () => onSelect(row) : undefined}>
                {columns.map((c, ci) => {
                  const content = c.render(row);
                  if (ci === 0 && selectable) {
                    return (
                      <td key={c.key} className={`align-${c.align ?? 'start'}`}>
                        <button
                          type="button"
                          className="row-select"
                          tabIndex={index === tabIndexRow ? 0 : -1}
                          aria-current={selected ? 'true' : undefined}
                          aria-label={rowLabel ? rowLabel(row) : undefined}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelect(row);
                          }}
                          onKeyDown={(e) => onKeyDown(e, index)}
                        >
                          {content}
                        </button>
                      </td>
                    );
                  }
                  return (
                    <td key={c.key} className={`align-${c.align ?? 'start'}`}>
                      {content}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
