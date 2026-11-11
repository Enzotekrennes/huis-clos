/**
 * The article of the Chat Control page: kicker, title, lead, date of the
 * facts and the warning that the negotiations move on, the sections with
 * the diagram and the attributed positions, then the numbered sources.
 *
 * Exposes `ChatControlArticle` and its props. Text comes from a
 * `ChatControlContent` (one per language) and the sources from `SOURCES`;
 * each call of a source is a superscript link to its entry in the list,
 * whose external link opens in a new tab without sending a referrer. A
 * source title, quoted in its own language, carries a `lang` attribute when
 * that language is not the page's, so it is read with the right voice.
 * Styles in chat-control.css.
 */
import { Fragment, useId } from 'react';
import type { ReactNode } from 'react';

import type { Block, ChatControlContent, Inline } from './content.ts';
import { ProtocolDiagram } from './ProtocolDiagram.tsx';
import { FACTS_CHECKED_ON, SOURCES, type Source, type SourceNumber } from './sources.ts';

/** Props of `ChatControlArticle`. */
export interface ChatControlArticleProps {
  /** Title of the page (kept in the app dictionaries, to be changed in one line). */
  readonly title: string;
  /** Text in the page language. */
  readonly content: ChatControlContent;
  /** Language of the page, for the dates of the sources. */
  readonly language: 'fr' | 'en';
  /** Formats a number for the language. */
  readonly formatNumber: (value: number) => string;
  /** Links back to the demo, shown under the lead and at the end. */
  readonly backLink: ReactNode;
}

/**
 * Formats an ISO date (YYYY-MM-DD) as a long date of the language.
 *
 * @param iso - The date.
 * @param language - Page language.
 * @returns "11 novembre 2026" or "11 November 2026".
 */
function longDate(iso: string, language: 'fr' | 'en'): string {
  return new Intl.DateTimeFormat(language === 'fr' ? 'fr-FR' : 'en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${iso}T00:00:00Z`));
}

/**
 * Anchor of a source in the list.
 *
 * @param number - Number of the source.
 * @returns The fragment identifier.
 */
function sourceAnchor(number: SourceNumber): string {
  return `source-${String(number)}`;
}

/**
 * Renders a run of text with its source calls.
 *
 * @param parts - Text and calls.
 * @param content - Texts (call labels).
 * @param format - Formats a number.
 * @returns The inline nodes.
 */
function renderInline(
  parts: readonly Inline[],
  content: ChatControlContent,
  format: (value: number) => string,
): ReactNode {
  return parts.map((part, index) =>
    typeof part === 'string' ? (
      // Parts have no identity but their order in the paragraph.
      <Fragment key={String(index)}>{part}</Fragment>
    ) : (
      <sup className="cc-call" key={String(index)}>
        {part.cite.map((number, position) => (
          <Fragment key={number}>
            {position === 0 ? null : ','}
            <a
              href={`#${sourceAnchor(number)}`}
              aria-label={content.sources.callLabel(format(number))}
            >
              {format(number)}
            </a>
          </Fragment>
        ))}
      </sup>
    ),
  );
}

/** Props of `SourceTitle`. */
interface SourceTitleProps {
  /** The source whose title is quoted. */
  readonly source: Source;
  /** Language of the page. */
  readonly language: 'fr' | 'en';
}

/**
 * Quotes the title of a source in its own language: `lang` on the `<cite>`
 * when the title's language is not the page's, and on its opening words when
 * they are written in yet another language than the rest of the title.
 *
 * @returns The `<cite>` element.
 */
function SourceTitle({ source, language }: SourceTitleProps) {
  const lang = source.titleLanguage === language ? undefined : source.titleLanguage;
  const lead = source.titleLead;
  if (lead === undefined || !source.title.startsWith(lead.text)) {
    return <cite lang={lang}>{source.title}</cite>;
  }
  // The lead is marked against the language around it: the title's.
  return (
    <cite lang={lang}>
      <span lang={lead.language === source.titleLanguage ? undefined : lead.language}>
        {lead.text}
      </span>
      {source.title.slice(lead.text.length)}
    </cite>
  );
}

/**
 * Renders the article.
 *
 * @returns An `<article>` with its sections and sources.
 */
export function ChatControlArticle({
  title,
  content,
  language,
  formatNumber,
  backLink,
}: ChatControlArticleProps) {
  const titleId = useId();
  const inline = (parts: readonly Inline[]) => renderInline(parts, content, formatNumber);
  const checkedDate = longDate(FACTS_CHECKED_ON, language);

  /**
   * Renders one block of a section.
   *
   * @param block - The block.
   * @param key - Key among its siblings.
   * @returns The element.
   */
  function renderBlock(block: Block, key: string): ReactNode {
    switch (block.kind) {
      case 'p':
        return <p key={key}>{inline(block.text)}</p>;
      case 'h3':
        return (
          <h3 key={key} className="cc-article__h3">
            {block.text}
          </h3>
        );
      case 'list':
        return (
          <ul key={key} className="cc-list">
            {block.items.map((item, index) => (
              <li key={String(index)}>{inline(item)}</li>
            ))}
          </ul>
        );
      case 'diagram':
        return <ProtocolDiagram key={key} strings={content.diagram} />;
      case 'positions':
        return (
          <div key={key} className="cc-positions">
            {block.groups.map((group) => (
              <section key={group.heading} className="cc-positions__group">
                <h3 className="cc-article__h3">{group.heading}</h3>
                <ul className="cc-positions__list">
                  {group.items.map((item) => (
                    <li key={item.who} className="cc-position">
                      <p className="cc-position__who">
                        <span>{item.who}</span>
                        <span className="cc-position__date">{item.date}</span>
                      </p>
                      <p>{inline(item.text)}</p>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        );
    }
  }

  return (
    <article className="cc-article" aria-labelledby={titleId}>
      <header className="cc-article__header">
        <p className="cc-article__kicker">{content.kicker}</p>
        <h1 className="cc-article__title" id={titleId}>
          {title}
        </h1>
        <p className="cc-article__lede">{inline(content.lede)}</p>
        <p className="cc-article__meta">
          <time dateTime={FACTS_CHECKED_ON}>{content.checked}</time> {content.evolving}
        </p>
        <div className="cc-article__back">{backLink}</div>
      </header>
      {content.sections.map((section) => (
        <section key={section.id} id={section.id} className="cc-article__section">
          <h2 className="cc-article__h2">{section.heading}</h2>
          {section.blocks.map((block, index) =>
            renderBlock(block, `${section.id}/${String(index)}`),
          )}
        </section>
      ))}
      <section className="cc-sources" aria-labelledby={`${titleId}-sources`}>
        <h2 className="cc-article__h2" id={`${titleId}-sources`}>
          {content.sources.heading}
        </h2>
        <p className="cc-sources__intro">
          {content.sources.intro} <span className="visually-hidden">{checkedDate}</span>
        </p>
        <ol className="cc-sources__list">
          {(Object.keys(SOURCES).map(Number) as SourceNumber[]).map((number) => {
            const source: Source = SOURCES[number];
            return (
              <li key={number} id={sourceAnchor(number)} value={number}>
                {source.publisher[language]}. <SourceTitle source={source} language={language} />.{' '}
                {source.date === null
                  ? content.sources.undated(checkedDate)
                  : longDate(source.date, language)}
                . {content.sources.kinds[source.kind]}.{' '}
                <a href={source.url} target="_blank" rel="noreferrer noopener">
                  {new URL(source.url).hostname}
                  <span className="visually-hidden"> {content.sources.opensNewTab}</span>
                </a>
              </li>
            );
          })}
        </ol>
      </section>
      <footer className="cc-article__footer">{backLink}</footer>
    </article>
  );
}
