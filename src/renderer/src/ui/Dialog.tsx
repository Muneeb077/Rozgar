/**
 * Modal dialog on the native `<dialog>` element: `showModal()` gives the focus trap, Escape and the
 * inert background for free. Focus returns to the element that was focused before opening.
 */
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Button, type ButtonVariant } from './controls';

export interface DialogProps {
  open: boolean;
  title: ReactNode;
  /** Called on Escape, the close button, or a footer button that closes. */
  onClose: () => void;
  children?: ReactNode;
  footer?: ReactNode;
  /** `alertdialog` for confirmations that interrupt (e.g. leave without saving). */
  role?: 'dialog' | 'alertdialog';
}

export function Dialog({ open, title, onClose, children, footer, role = 'dialog' }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const returnTo = useRef<Element | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      returnTo.current = document.activeElement;
      if (typeof el.showModal === 'function') el.showModal();
      else el.setAttribute('open', '');
    } else if (!open && el.open) {
      if (typeof el.close === 'function') el.close();
      else el.removeAttribute('open');
      const back = returnTo.current;
      if (back instanceof HTMLElement && back.isConnected) back.focus();
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="dialog"
      role={role === 'alertdialog' ? 'alertdialog' : undefined}
      aria-labelledby={titleId}
      aria-describedby={children ? bodyId : undefined}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {open ? (
        <>
          <h2 className="dialog-title" id={titleId}>
            {title}
          </h2>
          {children ? (
            <div className="dialog-body" id={bodyId}>
              {children}
            </div>
          ) : null}
          <div className="dialog-footer">{footer ?? <Button onClick={onClose}>Close</Button>}</div>
        </>
      ) : null}
    </dialog>
  );
}

export interface ConfirmDialogProps {
  open: boolean;
  title: ReactNode;
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  confirmVariant?: ButtonVariant;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Two-button confirmation. The cancel button gets initial focus (the safe choice). */
export function ConfirmDialog({ open, title, children, confirmLabel, cancelLabel = 'Cancel', confirmVariant = 'primary', busy, onConfirm, onCancel }: ConfirmDialogProps) {
  return (
    <Dialog
      open={open}
      title={title}
      onClose={onCancel}
      role="alertdialog"
      footer={
        <>
          <Button onClick={onCancel} autoFocus>
            {cancelLabel}
          </Button>
          <Button variant={confirmVariant} onClick={onConfirm} busy={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}
