/**
 * The Chat Control page at `/pourquoi-chat-control`: readable without a
 * room, with the "not audited" strip, the top bar (back to the demo,
 * language), then the article.
 *
 * Exposes `ChatControlPage`. The title comes from the app dictionaries
 * (`chatControl.title`), so it changes in one line; the article text comes
 * from `features/chat-control`, one complete text per language. An address
 * with a fragment (`#source-7`, a section) lands on its target once the page
 * is drawn, since the browser looked for it before the app had rendered it.
 */
import { useEffect } from 'react';

import { buttonClassName, Icon } from '../../components/ui/index.ts';
import { CHAT_CONTROL_CONTENT, ChatControlArticle } from '../../features/chat-control/index.ts';
import { useLanguage } from '../../features/i18n/index.ts';
import { DisclaimerStrip } from '../chrome/DisclaimerStrip.tsx';
import { LanguageSwitch } from '../chrome/LanguageSwitch.tsx';
import { Topbar } from '../chrome/Topbar.tsx';
import { HOME_PATH } from '../routing/routes.ts';
import { Link } from '../routing/Link.tsx';
import { useStrings } from '../strings.ts';

/** Gestures by which the visitor takes over the scroll position. */
const VISITOR_SCROLL_EVENTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;

/**
 * Brings the target of the address fragment into view after the first
 * render: the browser looks for it on load, before the app has drawn the page.
 * The page keeps settling afterwards (the fonts arrive and the text reflows),
 * so the target is brought back each time the page changes height, until the
 * visitor scrolls, types or clicks. The scroll is instant (no smooth
 * behaviour is set anywhere), so it never animates, whatever
 * `prefers-reduced-motion` says.
 *
 * @remarks Scrolls the window; observes the size of `<body>` and listens to
 *   the visitor's first gesture, until then or until the page is left.
 */
function useFragmentTarget(): void {
  useEffect(() => {
    const id = fragmentId(window.location.hash);
    const target = id === null ? null : document.getElementById(id);
    if (target === null) {
      return;
    }
    target.scrollIntoView({ block: 'start' });
    const follow = new ResizeObserver(() => {
      target.scrollIntoView({ block: 'start' });
    });
    follow.observe(document.body);
    const release = (): void => {
      follow.disconnect();
      for (const name of VISITOR_SCROLL_EVENTS) {
        window.removeEventListener(name, release, true);
      }
    };
    for (const name of VISITOR_SCROLL_EVENTS) {
      window.addEventListener(name, release, { capture: true, passive: true });
    }
    return release;
  }, []);
}

/**
 * Reads the element identifier of an address fragment.
 *
 * @param hash - `location.hash`, with its `#` or empty.
 * @returns The decoded identifier, or `null` when there is none or it is malformed.
 */
function fragmentId(hash: string): string | null {
  if (hash.length < 2) {
    return null;
  }
  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    // A malformed escape cannot name an element of the page.
    return null;
  }
}

/**
 * Renders the page.
 *
 * @returns The page, its `<main>` holding the article.
 * @remarks Scrolls to the target of the address fragment once the page is drawn.
 */
export function ChatControlPage() {
  const strings = useStrings().chatControl;
  const { language } = useLanguage();
  const content = CHAT_CONTROL_CONTENT[language];
  const number = new Intl.NumberFormat(language);
  useFragmentTarget();
  const backLink = (
    <Link className={buttonClassName({ variant: 'secondary' })} to={HOME_PATH}>
      <Icon name="back" />
      {content.back}
    </Link>
  );
  return (
    <div className="cc-page">
      <DisclaimerStrip withChatControlLink={false} />
      <Topbar
        tools={
          <>
            <Link className="cc-topbar-link" to={HOME_PATH}>
              {content.back}
            </Link>
            <LanguageSwitch />
          </>
        }
      />
      <main className="cc-main">
        <ChatControlArticle
          title={strings.title}
          content={content}
          language={language}
          formatNumber={(value) => number.format(value)}
          backLink={backLink}
        />
      </main>
    </div>
  );
}
