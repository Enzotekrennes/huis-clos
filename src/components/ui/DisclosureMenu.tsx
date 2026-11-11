/**
 * A button that shows or hides a small panel of actions under it: the
 * "More" menu of the room header.
 *
 * Exposes `DisclosureMenu` and its props. Built as a disclosure (button with
 * `aria-expanded` and a panel), not as an ARIA `menu`, so the panel holds
 * ordinary links, buttons and form controls reached with Tab. `Escape` closes
 * the panel and returns focus to the button; a click outside closes it; a
 * click on a link or button inside closes it after the action runs.
 * Styles in DisclosureMenu.css.
 */
import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, ReactNode, RefObject } from 'react';

import { Button } from './Button.tsx';
import './DisclosureMenu.css';

/** Props of `DisclosureMenu`. */
export interface DisclosureMenuProps {
  /** Accessible name of the toggle button, which only shows an icon. */
  readonly label: string;
  /** Content of the panel: links, buttons, controls. */
  readonly children: ReactNode;
  /**
   * Reference to the toggle button, for a caller that must give focus back
   * to it (a dialog opened from an item of the closed panel).
   */
  readonly toggleRef?: RefObject<HTMLButtonElement | null>;
}

/**
 * Renders the toggle button and, when open, its panel.
 *
 * @returns The menu container.
 * @remarks Listens to `pointerdown` on the document while open, to close on
 *   an outside click.
 */
export function DisclosureMenu({ label, children, toggleRef }: DisclosureMenuProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const ownButtonRef = useRef<HTMLButtonElement>(null);
  const buttonRef = toggleRef ?? ownButtonRef;
  const panelId = useId();

  useEffect(() => {
    if (!open) {
      return;
    }
    /**
     * Closes the panel when the pointer goes down outside the menu.
     *
     * @param event - The pointer event on the document.
     */
    function closeOnOutsidePointer(event: PointerEvent): void {
      if (event.target instanceof Node && containerRef.current?.contains(event.target) !== true) {
        setOpen(false);
      }
    }
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
    };
  }, [open]);

  /**
   * Closes the panel on `Escape` and gives focus back to the toggle.
   *
   * @param event - Key pressed inside the menu.
   */
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape' && open) {
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    }
  }

  /**
   * Closes the panel once a link or a button inside it was used.
   *
   * @param event - Click inside the panel.
   */
  function handlePanelClick(event: MouseEvent<HTMLDivElement>): void {
    if (event.target instanceof Element && event.target.closest('a, button') !== null) {
      setOpen(false);
    }
  }

  return (
    <div className="disclosure-menu" ref={containerRef} onKeyDown={handleKeyDown}>
      <Button
        ref={buttonRef}
        variant="icon"
        icon="more"
        aria-label={label}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          setOpen((current) => !current);
        }}
      />
      <div
        className="disclosure-menu__panel"
        id={panelId}
        hidden={!open}
        onClick={handlePanelClick}
      >
        {children}
      </div>
    </div>
  );
}
