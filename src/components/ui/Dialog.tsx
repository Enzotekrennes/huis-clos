/**
 * Modal confirmation dialog built on the native `<dialog>` element: focus is
 * kept inside while it is open, `Escape` closes it, and the browser returns
 * focus to the control that opened it.
 *
 * Exposes `Dialog` and its props. Controlled: the caller owns `open` and is
 * told through `onClose` when the visitor dismisses it; the dialog stays
 * shown until the caller sets `open` to `false`, even if the browser closes
 * it on its own. Two sizes: `regular`, a centred confirmation box, and
 * `full`, which takes the whole screen for content that needs the room (the
 * safety number on a phone). Styles in Dialog.css.
 */
import { useEffect, useId, useRef } from 'react';
import type { ReactNode, RefObject } from 'react';

import './Dialog.css';

/** Props of `Dialog`. */
export interface DialogProps {
  /** Whether the dialog is shown. */
  readonly open: boolean;
  /** Called when the visitor dismisses the dialog (`Escape`, or a cancel action). */
  readonly onClose: () => void;
  /** Title, also the accessible name of the dialog. */
  readonly title: ReactNode;
  /** Explanation of what the action does. */
  readonly children: ReactNode;
  /** Buttons, the safe choice first. */
  readonly actions: ReactNode;
  /**
   * Element to focus once the dialog closes, when the control that opened it
   * no longer exists or is hidden (an item of a closed menu). Without it the
   * browser returns focus to that control.
   */
  readonly returnFocusRef?: RefObject<HTMLElement | null>;
  /** `regular` (centred box, the default) or `full` (the whole screen). */
  readonly size?: 'regular' | 'full';
}

/**
 * Renders the dialog and opens or closes it as a modal when `open` changes.
 *
 * @returns The `<dialog>` element (in the DOM even when closed).
 */
export function Dialog({
  open,
  onClose,
  title,
  children,
  actions,
  returnFocusRef,
  size = 'regular',
}: DialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) {
      return;
    }
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
      returnFocusRef?.current?.focus();
    }
  }, [open, returnFocusRef]);

  return (
    <dialog
      ref={dialogRef}
      className={size === 'full' ? 'dialog dialog--full' : 'dialog'}
      aria-labelledby={titleId}
      onCancel={(event) => {
        // The parent owns `open`: it closes the dialog by re-rendering.
        event.preventDefault();
        onClose();
      }}
      onClose={() => {
        // A browser may close a modal despite a refused `cancel` (a second
        // Escape in a row): while the parent still wants it open, show it again
        // so a pending action and its outcome stay visible.
        if (open) {
          dialogRef.current?.showModal();
        }
      }}
    >
      <h2 className="dialog__title" id={titleId}>
        {title}
      </h2>
      <div className="dialog__body">{children}</div>
      <div className="dialog__actions">{actions}</div>
    </dialog>
  );
}
