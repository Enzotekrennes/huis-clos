/**
 * The "Data and privacy" page at `/donnees-et-confidentialite`: readable
 * without a room, with the "not audited" strip, the top bar (back to the
 * demo, language), then the notice in one reading column.
 *
 * Exposes `PrivacyPage`, its props and `contactText`. The text lives in the
 * app dictionaries (`privacy`), one complete text per language. The contact
 * line comes from the build setting `VITE_CONTACT_URL` (`src/env.ts`, rule in
 * `src/contact-url.ts`): a
 * build without it shows the page without that line, never a dead link.
 *
 * What each section states, and where the code makes it true:
 * - relay: the tables and what deletes their rows (`worker/room-relay.ts`,
 *   `SCHEMA_SQL`, envelope acknowledgement, one-time prekey served, purge
 *   `ROOM_INACTIVITY_TTL_MS` after the last authenticated activity, purge on
 *   entry and hourly retry of a failed alarm, D13, D16, D18, D19); what other
 *   participants see (`worker/server-view.ts`, the intruder mode, D10);
 * - browser: the IndexedDB stores (`features/keystore/database.ts`), the
 *   `sessionStorage` keys (tab identity, teaching mode, intruder target) and
 *   the language in `localStorage` (`features/i18n/storage.ts`); "Leave the
 *   room" erases one identity (`features/keystore/erase.ts`);
 * - host: the relay's log lines (`logEvent` in `worker/room-relay.ts`) and
 *   the logging settings (`wrangler.jsonc`, D20);
 * - nothing else: the policy of `src/shared/security-headers.ts` loads
 *   nothing from another origin, and the fonts are bundled (`styles/fonts.css`).
 * Statements about the host's own processing and the legal basis cannot be
 * checked in the code; they are the author's to confirm.
 */
import type { ReactNode } from 'react';

import { buttonClassName, Icon } from '../../components/ui/index.ts';
import { ENV } from '../../env.ts';
import { DisclaimerStrip } from '../chrome/DisclaimerStrip.tsx';
import { LanguageSwitch } from '../chrome/LanguageSwitch.tsx';
import { Topbar } from '../chrome/Topbar.tsx';
import { HOME_PATH } from '../routing/routes.ts';
import { Link } from '../routing/Link.tsx';
import { useStrings } from '../strings.ts';
import type { Paragraphs, PrivacySection } from '../strings.fr.ts';
import './privacy.css';

/** Props of `PrivacyPage`. */
export interface PrivacyPageProps {
  /**
   * Where to reach the author, an `https:` or `mailto:` address; `null`
   * leaves the contact line out. Defaults to the build setting.
   */
  readonly contactUrl?: string | null;
}

/**
 * Text of the contact link: what a reader would write down.
 *
 * @param url - A contact address accepted by `parseContactUrl`.
 * @returns The email address of a `mailto:` link, its escapes decoded (left
 *   as written when one is malformed, so the page still renders); the host
 *   and path of a web address, without protocol or trailing slash.
 */
export function contactText(url: string): string {
  const parsed = new URL(url);
  if (parsed.protocol === 'mailto:') {
    try {
      return decodeURIComponent(parsed.pathname);
    } catch {
      // A malformed escape (`%E0%A4%A`) cannot be decoded: the address as written still reads.
      return parsed.pathname;
    }
  }
  const path = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/$/, '');
  return `${parsed.host}${path}${parsed.search}`;
}

/** Props of `ExternalLink`. */
interface ExternalLinkProps {
  /** Address of another site. */
  readonly href: string;
  /** Visible text of the link. */
  readonly children: string;
  /** Said after the text: the link opens in a new tab. */
  readonly newTabHint: string;
}

/**
 * Link to another site: new tab, no referrer, no handle on this window, and
 * a name that says it opens a new tab.
 *
 * @returns The `<a>` element.
 */
function ExternalLink({ href, children, newTabHint }: ExternalLinkProps) {
  return (
    <a href={href} target="_blank" rel="noreferrer noopener">
      {children}
      <span className="visually-hidden"> {newTabHint}</span>
    </a>
  );
}

/** Props of `RunsParagraphs`. */
interface RunsParagraphsProps {
  /** Paragraphs to render, each a list of runs. */
  readonly paragraphs: Paragraphs;
  /** Said after each external link. */
  readonly newTabHint: string;
}

/**
 * Renders paragraphs made of text and links.
 *
 * @returns One `<p>` per paragraph.
 */
function RunsParagraphs({ paragraphs, newTabHint }: RunsParagraphsProps) {
  return paragraphs.map((runs, index) => (
    // Paragraphs are fixed text: their order is their identity.
    <p key={String(index)}>
      {runs.map((run, position) =>
        typeof run === 'string' ? (
          run
        ) : (
          <ExternalLink key={String(position)} href={run.href} newTabHint={newTabHint}>
            {run.text}
          </ExternalLink>
        ),
      )}
    </p>
  ));
}

/** Props of `Section`. */
interface SectionProps {
  /** Title and paragraphs of the section. */
  readonly section: PrivacySection;
  /** Said after each external link. */
  readonly newTabHint: string;
  /** Content placed between the title and the paragraphs. */
  readonly lead?: ReactNode;
  /** Content placed after the paragraphs. */
  readonly children?: ReactNode;
}

/**
 * Renders one titled section of the notice.
 *
 * @returns A `<section>` with its level-2 heading.
 */
function Section({ section, newTabHint, lead, children }: SectionProps) {
  return (
    <section className="privacy__section">
      <h2 className="privacy__h2">{section.title}</h2>
      {lead}
      <RunsParagraphs paragraphs={section.paragraphs} newTabHint={newTabHint} />
      {children}
    </section>
  );
}

/**
 * Renders the page.
 *
 * @returns The page, its `<main>` holding the notice.
 */
export function PrivacyPage({ contactUrl = ENV.contactUrl }: PrivacyPageProps) {
  const strings = useStrings();
  const text = strings.privacy;
  const hint = text.opensNewTab;
  const backLink = (
    <Link className={buttonClassName({ variant: 'secondary' })} to={HOME_PATH}>
      <Icon name="back" />
      {text.back}
    </Link>
  );
  return (
    <div className="privacy-page">
      <DisclaimerStrip />
      <Topbar
        tools={
          <>
            <Link className="privacy-topbar-link" to={HOME_PATH}>
              {text.back}
            </Link>
            <LanguageSwitch />
          </>
        }
      />
      <main className="privacy-main">
        <article className="privacy" aria-labelledby="privacy-title">
          <header>
            <h1 className="privacy__title" id="privacy-title">
              {text.title}
            </h1>
            <p className="privacy__lede">{text.lede}</p>
            <div className="privacy__back">{backLink}</div>
          </header>
          <Section section={text.controller} newTabHint={hint} />
          <Section
            section={text.relay}
            newTabHint={hint}
            lead={
              <>
                <p>{text.relay.intro}</p>
                <ul className="privacy__list">
                  {text.relay.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </>
            }
          />
          <Section section={text.browser} newTabHint={hint} />
          <Section section={text.host} newTabHint={hint} />
          <Section section={text.absent} newTabHint={hint} />
          <Section section={text.purpose} newTabHint={hint}>
            <p>{strings.disclaimer.text}</p>
          </Section>
          <Section section={text.rights} newTabHint={hint}>
            {contactUrl === null ? null : (
              <>
                <p>{text.rights.contactIntro}</p>
                <p className="privacy__contact">
                  <span className="privacy__contact-label">{text.rights.contactLabel}</span>{' '}
                  {contactUrl.startsWith('mailto:') ? (
                    <a href={contactUrl}>{contactText(contactUrl)}</a>
                  ) : (
                    <ExternalLink href={contactUrl} newTabHint={hint}>
                      {contactText(contactUrl)}
                    </ExternalLink>
                  )}
                </p>
              </>
            )}
            <RunsParagraphs paragraphs={text.rights.after} newTabHint={hint} />
          </Section>
          <footer className="privacy__footer">{backLink}</footer>
        </article>
      </main>
    </div>
  );
}
