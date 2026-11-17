/**
 * The few DOM types used by functions that Playwright runs **inside the page** (`evaluate`). The main
 * process tsconfig has no DOM lib on purpose, so these are declared narrowly here. Functions passed
 * to `evaluate` must be self-contained: no imports, no closures over module scope.
 */
export interface DomElement {
  readonly tagName: string;
  readonly id: string;
  readonly className: unknown;
  readonly textContent: string | null;
  readonly parentElement: DomElement | null;
  readonly children: ArrayLike<DomElement>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  hasAttribute(name: string): boolean;
  querySelector(sel: string): DomElement | null;
  querySelectorAll(sel: string): ArrayLike<DomElement>;
  closest(sel: string): DomElement | null;
  matches(sel: string): boolean;
  contains(other: DomElement): boolean;
  cloneNode(deep: boolean): DomElement;
  remove(): void;
  getClientRects(): ArrayLike<unknown>;
  /** Form controls only. */
  readonly type?: string;
  readonly value?: string;
  readonly checked?: boolean;
  readonly form?: DomElement | null;
  readonly options?: ArrayLike<{ readonly text: string; readonly value: string; readonly disabled: boolean }>;
  readonly multiple?: boolean;
  readonly required?: boolean;
  readonly disabled?: boolean;
  readonly files?: ArrayLike<{ readonly name: string; readonly size: number }> | null;
}

export interface DomEvent {
  readonly target: unknown;
  readonly key?: string;
  preventDefault(): void;
  stopImmediatePropagation(): void;
}

export interface DomWindow {
  readonly document: {
    readonly body: DomElement | null;
    readonly documentElement: DomElement;
    querySelector(sel: string): DomElement | null;
    querySelectorAll(sel: string): ArrayLike<DomElement>;
    getElementById(id: string): DomElement | null;
  };
  readonly location: { readonly href: string };
  addEventListener(type: string, fn: (e: DomEvent) => void, capture: boolean): void;
  removeEventListener(type: string, fn: (e: DomEvent) => void, capture: boolean): void;
  [key: string]: unknown;
}
