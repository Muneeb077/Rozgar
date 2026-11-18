/**
 * The frame of every screen: title (h2), optional description and actions, then the body. After a
 * navigation the title receives focus, so keyboard and screen-reader users land on the new screen.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { useRouter } from './router';

export interface ScreenProps {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** Above the title, e.g. a back button. */
  before?: ReactNode;
  children: ReactNode;
  /** `wide` lets split layouts use the full width. */
  layout?: 'default' | 'wide';
  testId?: string;
}

export function Screen({ title, description, actions, before, children, layout = 'default', testId }: ScreenProps) {
  const { navSeq } = useRouter();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (navSeq > 0) heading.current?.focus();
  }, [navSeq]);

  return (
    <div className={`screen screen-${layout}`} data-testid={testId}>
      {before}
      <header className="screen-head">
        <div className="screen-head-text">
          <h2 id="screen-title" ref={heading} tabIndex={-1} className="screen-title">
            {title}
          </h2>
          {description ? <p className="screen-desc">{description}</p> : null}
        </div>
        {actions ? <div className="screen-actions">{actions}</div> : null}
      </header>
      {children}
    </div>
  );
}
