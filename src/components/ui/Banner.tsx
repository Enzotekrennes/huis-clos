/**
 * Full-width messages about the state of the page: `Notice`, the one-line
 * "not audited" strip on top of every room screen, and `Banner`, a status
 * block (connection, failure) with a title, a sentence and optional actions.
 *
 * Exposes both components, their props and `BannerTone`. A tone is never
 * carried by colour alone: each one has its own icon, and the title says it
 * in words. Banners are not dismissible unless the caller adds an action.
 * Styles in Banner.css.
 */
import type { ReactNode } from 'react';

import { Icon, type IconName } from './Icon.tsx';
import './Banner.css';

/** Tone of a banner, each with its default icon. */
export type BannerTone = 'info' | 'warning' | 'error' | 'success';

/** Icon drawn for each tone when the caller does not choose one. */
const TONE_ICONS: Readonly<Record<BannerTone, IconName>> = {
  info: 'info',
  warning: 'alert',
  error: 'alert',
  success: 'check',
};

/** Props of `Notice`. */
export interface NoticeProps {
  /** Text of the strip; keep it to one line on a phone. */
  readonly children: ReactNode;
  /** Element pushed to the right end of the strip (a link). */
  readonly trailing?: ReactNode;
}

/**
 * Renders the warning strip: alert icon, text, optional trailing link.
 *
 * @returns A `role="note"` block; it is not a live region, the text is static.
 */
export function Notice({ children, trailing }: NoticeProps) {
  return (
    <div className="notice" role="note">
      <Icon name="alert" className="notice__icon" />
      <p className="notice__text">{children}</p>
      {trailing === undefined ? null : <div className="notice__trailing">{trailing}</div>}
    </div>
  );
}

/** Props of `Banner`. */
export interface BannerProps {
  /** Tone: background, icon colour and default icon. */
  readonly tone: BannerTone;
  /** Short title, in bold. */
  readonly title: ReactNode;
  /** Explanation under the title. */
  readonly children?: ReactNode;
  /** Buttons or links under the explanation. */
  readonly actions?: ReactNode;
  /** Icon replacing the tone's default one. */
  readonly icon?: IconName;
  /**
   * Live region role. `status` for news that can wait, `alert` for a failure
   * that blocks the visitor; `undefined` when another region already
   * announces the change.
   */
  readonly role?: 'status' | 'alert';
}

/**
 * Renders a status block across the width of its container.
 *
 * @returns The banner element.
 */
export function Banner({ tone, title, children, actions, icon, role }: BannerProps) {
  return (
    <div className={`banner banner--${tone}`} role={role}>
      <Icon name={icon ?? TONE_ICONS[tone]} className="banner__icon" />
      <div className="banner__body">
        <p className="banner__title">{title}</p>
        {children === undefined ? null : <div className="banner__text">{children}</div>}
        {actions === undefined ? null : <div className="banner__actions">{actions}</div>}
      </div>
    </div>
  );
}
