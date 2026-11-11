/**
 * Link to another screen of the app, navigating without reloading the page.
 *
 * Exposes `Link` and its props. It stays a real `<a href>`: a middle click,
 * a modifier click or "open in a new tab" keep their browser behaviour, which
 * matters here since the demo is played in two tabs.
 */
import type { AnchorHTMLAttributes, MouseEvent } from 'react';

import { navigate, type AppHistoryState } from './router.ts';

/** Props of `Link`: native anchor attributes plus the target path. */
export interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  /** Path of the app, starting with `/`. */
  readonly to: string;
  /** History state stored with the new entry. */
  readonly state?: AppHistoryState;
}

/**
 * Renders the anchor and intercepts plain left clicks.
 *
 * @returns The `<a>` element.
 */
export function Link({ to, state, onClick, ...rest }: LinkProps) {
  /**
   * Navigates in place for a plain left click; lets the browser handle the rest.
   *
   * @param event - The click on the link.
   */
  function handleClick(event: MouseEvent<HTMLAnchorElement>): void {
    onClick?.(event);
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      (rest.target !== undefined && rest.target !== '_self')
    ) {
      return;
    }
    event.preventDefault();
    navigate(to, state === undefined ? {} : { state });
  }

  return <a {...rest} href={to} onClick={handleClick} />;
}
