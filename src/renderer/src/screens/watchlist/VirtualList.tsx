/**
 * Simple windowing for long, fixed-height lists (the import preview's up to 2,000 review rows): only
 * the rows in view (plus a small overscan) are in the DOM. The viewport height is fixed, so nothing is
 * measured; spacers above and below keep the scrollbar honest.
 */
import { useState, type ReactNode } from 'react';

export interface VirtualListProps<T> {
  items: readonly T[];
  /** Height of every row in px (CSS must match). */
  rowHeight: number;
  /** Viewport height in px when the list is longer than it. */
  maxHeight: number;
  itemKey: (item: T) => string | number;
  renderItem: (item: T) => ReactNode;
  label: string;
  className?: string;
  testId?: string;
}

const OVERSCAN = 6;

export function VirtualList<T>({ items, rowHeight, maxHeight, itemKey, renderItem, label, className, testId }: VirtualListProps<T>) {
  const [scrollTop, setScrollTop] = useState(0);
  const height = Math.min(items.length * rowHeight, maxHeight);
  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN);
  const last = Math.min(items.length, Math.ceil((scrollTop + maxHeight) / rowHeight) + OVERSCAN);
  const visible = items.slice(first, last);
  return (
    <div
      className={['vlist', className ?? ''].filter(Boolean).join(' ')}
      style={{ height }}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      data-testid={testId}
      role="group"
      aria-label={label}
    >
      <ul className="vlist-inner" style={{ height: items.length * rowHeight, paddingTop: first * rowHeight }}>
        {visible.map((item) => (
          <li key={itemKey(item)} className="vlist-row" style={{ height: rowHeight }}>
            {renderItem(item)}
          </li>
        ))}
      </ul>
    </div>
  );
}
