/**
 * The project's own icon set: line icons drawn on a 20 px grid with a 1.5 px
 * stroke and round caps, painted with `currentColor` so they take the colour
 * of the text they sit next to.
 *
 * Exposes `Icon`, its props and the `IconName` union. Icons are decorative
 * by default (`aria-hidden`): the meaning always travels in a visible text or
 * in the accessible name of the control that holds the icon. No icon library:
 * twenty paths do not justify a dependency.
 */
import type { ReactNode } from 'react';

import './Icon.css';

/** Paths of every icon, keyed by name; all share the `0 0 20 20` view box. */
const ICON_PATHS = {
  alert: (
    <>
      <path d="M10 3 2 17h16L10 3Z" />
      <path d="M10 8v4M10 14.5v.01" />
    </>
  ),
  info: (
    <>
      <circle cx="10" cy="10" r="7.5" />
      <path d="M10 9v5M10 6.5v.01" />
    </>
  ),
  lock: (
    <>
      <rect x="4" y="9" width="12" height="8" rx="1.5" />
      <path d="M7 9V6.5a3 3 0 0 1 6 0V9" />
    </>
  ),
  unlock: (
    <>
      <rect x="4" y="9" width="12" height="8" rx="1.5" />
      <path d="M7 9V6.5a3 3 0 0 1 5.8-1" />
    </>
  ),
  server: (
    <>
      <rect x="3" y="3" width="14" height="6" rx="1" />
      <rect x="3" y="11" width="14" height="6" rx="1" />
      <path d="M6 6h.01M6 14h.01" />
    </>
  ),
  key: (
    <>
      <circle cx="7" cy="10" r="3.5" />
      <path d="M10.5 10H17M14.5 10v3M17 10v2" />
    </>
  ),
  'shield-check': (
    <>
      <path d="M10 2.5 4 5v5c0 3.5 2.6 6.3 6 7.5 3.4-1.2 6-4 6-7.5V5l-6-2.5Z" />
      <path d="m7.5 10 2 2 3.5-4" />
    </>
  ),
  shield: <path d="M10 2.5 4 5v5c0 3.5 2.6 6.3 6 7.5 3.4-1.2 6-4 6-7.5V5l-6-2.5Z" />,
  'shield-x': (
    <>
      <path d="M10 2.5 4 5v5c0 3.5 2.6 6.3 6 7.5 3.4-1.2 6-4 6-7.5V5l-6-2.5Z" />
      <path d="m8 8 4 4M12 8l-4 4" />
    </>
  ),
  eye: (
    <>
      <path d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10Z" />
      <circle cx="10" cy="10" r="2.5" />
    </>
  ),
  retry: (
    <>
      <path d="M16 10a6 6 0 1 1-1.8-4.3" />
      <path d="M16 3.5v3.5h-3.5" />
    </>
  ),
  chevron: <path d="m7 8 3 3 3-3" />,
  link: (
    <>
      <path d="M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-.9.9" />
      <path d="M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l.9-.9" />
    </>
  ),
  globe: (
    <>
      <circle cx="10" cy="10" r="7.5" />
      <path d="M2.5 10h15M10 2.5c2 2.2 3 4.7 3 7.5s-1 5.3-3 7.5c-2-2.2-3-4.7-3-7.5s1-5.3 3-7.5Z" />
    </>
  ),
  copy: (
    <>
      <rect x="7" y="7" width="10" height="10" rx="1.5" />
      <path d="M13 7V4.5A1.5 1.5 0 0 0 11.5 3h-7A1.5 1.5 0 0 0 3 4.5v7A1.5 1.5 0 0 0 4.5 13H7" />
    </>
  ),
  more: <path d="M5 10h.01M10 10h.01M15 10h.01" />,
  send: <path d="M3 10h11M10 5l5 5-5 5" />,
  back: <path d="M17 10H6M10 5l-5 5 5 5" />,
  check: <path d="m5 10.5 3 3 7-7" />,
  clock: (
    <>
      <circle cx="10" cy="10" r="7.5" />
      <path d="M10 6v4l2.5 2" />
    </>
  ),
  exit: (
    <>
      <path d="M8 3H4.5A1.5 1.5 0 0 0 3 4.5v11A1.5 1.5 0 0 0 4.5 17H8" />
      <path d="M13 6l4 4-4 4M17 10H8" />
    </>
  ),
} satisfies Record<string, ReactNode>;

/** Name of an icon of the set. */
export type IconName = keyof typeof ICON_PATHS;

/** Props of `Icon`. */
export interface IconProps {
  /** Which icon to draw. */
  readonly name: IconName;
  /** `small` (16 px) inside tags and hints; `regular` (20 px) everywhere else. */
  readonly size?: 'regular' | 'small';
  /** Extra class names, for placement only (margins, rotation). */
  readonly className?: string;
}

/**
 * Draws one icon of the set, hidden from assistive technologies.
 *
 * @returns An inline `<svg>` sized by the icon tokens.
 */
export function Icon({ name, size = 'regular', className }: IconProps) {
  const classes = ['icon', size === 'small' ? 'icon--small' : '', className ?? '']
    .filter(Boolean)
    .join(' ');
  return (
    <svg className={classes} viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      {ICON_PATHS[name]}
    </svg>
  );
}
