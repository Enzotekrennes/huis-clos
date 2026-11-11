/**
 * Raised block that groups related content: the long "not audited" warning
 * on the home page and the empty and waiting states of the thread.
 *
 * Exposes `Card` and its props. The `warning` tone draws the alert icon in
 * front of the content, so the tone never rests on colour alone. Styles in
 * Card.css.
 */
import type { ReactNode } from 'react';

import { Icon, type IconName } from './Icon.tsx';
import './Card.css';

/** Props of `Card`. */
export interface CardProps {
  /** Content of the card. */
  readonly children: ReactNode;
  /** `default` (surface and hairline) or `warning` (alert background and icon). */
  readonly tone?: 'default' | 'warning';
  /** Icon in front of the content; the `warning` tone defaults to the alert icon. */
  readonly icon?: IconName;
  /** ARIA role, `note` for a warning that is part of the page. */
  readonly role?: 'note' | 'region';
  /** Accessible name, required by `role="region"`. */
  readonly 'aria-label'?: string;
  /** Extra class names, for placement only. */
  readonly className?: string;
}

/**
 * Renders the card.
 *
 * @returns A `<div>` with an optional leading icon.
 */
export function Card({
  children,
  tone = 'default',
  icon,
  role,
  className,
  'aria-label': ariaLabel,
}: CardProps) {
  const leading = icon ?? (tone === 'warning' ? 'alert' : undefined);
  return (
    <div
      className={['card', `card--${tone}`, className ?? ''].filter(Boolean).join(' ')}
      role={role}
      aria-label={ariaLabel}
    >
      {leading === undefined ? null : <Icon name={leading} className="card__icon" />}
      <div className="card__body">{children}</div>
    </div>
  );
}
