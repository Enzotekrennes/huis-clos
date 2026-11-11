/**
 * A short full page: title, explanation and the ways out. Used for addresses
 * that lead nowhere, for a room this tab cannot use (full, expired, opened
 * elsewhere) and for the provisional Chat Control page.
 *
 * Exposes `StatusPage` and its props. Carries the one-line "not audited"
 * strip like every screen but the home page. Always offers at least one action, so
 * the visitor is never stuck on a dead end.
 */
import type { ReactNode } from 'react';

import { Icon, type IconName } from '../../components/ui/index.ts';
import { DisclaimerStrip } from './DisclaimerStrip.tsx';
import { LanguageSwitch } from './LanguageSwitch.tsx';
import { Topbar } from './Topbar.tsx';
import './StatusPage.css';

/** Props of `StatusPage`. */
export interface StatusPageProps {
  /** Page heading. */
  readonly title: ReactNode;
  /** Icon in front of the heading, with the tone it carries. */
  readonly icon?: IconName;
  /** Tone of the icon; the heading always says the state in words. */
  readonly tone?: 'neutral' | 'warning' | 'error';
  /** Explanation. */
  readonly children: ReactNode;
  /** Buttons or links, the recommended one first. */
  readonly actions: ReactNode;
  /** Whether the warning strip links to the Chat Control page (not from that page). */
  readonly withChatControlLink?: boolean;
}

/**
 * Renders the page with the common top bar.
 *
 * @returns The page.
 */
export function StatusPage({
  title,
  icon,
  tone = 'neutral',
  children,
  actions,
  withChatControlLink = true,
}: StatusPageProps) {
  return (
    <div className="status-page">
      <DisclaimerStrip withChatControlLink={withChatControlLink} />
      <Topbar tools={<LanguageSwitch />} />
      <main className="status-page__main">
        <h1 className={`status-page__title status-page__title--${tone}`}>
          {icon === undefined ? null : <Icon name={icon} />}
          <span>{title}</span>
        </h1>
        <div className="status-page__text">{children}</div>
        <div className="status-page__actions">{actions}</div>
      </main>
    </div>
  );
}
