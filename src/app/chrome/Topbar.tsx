/**
 * The top bar of every screen: the "Huis clos" brand link to the home page
 * on the left, the screen's own tools on the right.
 *
 * Exposes `Topbar` and its props. The room screen inserts its identity line
 * ("You are Alice · Bob online") between the two through `children`.
 */
import type { ReactNode } from 'react';

import { HOME_PATH } from '../routing/routes.ts';
import { Link } from '../routing/Link.tsx';
import { useStrings } from '../strings.ts';
import './Topbar.css';

/** Props of `Topbar`. */
export interface TopbarProps {
  /** Content right after the brand (identity and presence). */
  readonly children?: ReactNode;
  /** Controls pushed to the right end (language, menu). */
  readonly tools: ReactNode;
}

/**
 * Renders the bar as the page `<header>`.
 *
 * @returns The header element.
 */
export function Topbar({ children, tools }: TopbarProps) {
  const strings = useStrings();
  return (
    <header className="topbar">
      <Link className="topbar__brand" to={HOME_PATH} aria-label={strings.app.homeLink}>
        {strings.app.name}
      </Link>
      {children}
      <div className="topbar__tools">{tools}</div>
    </header>
  );
}
