/**
 * The Chat Control page at `/pourquoi-chat-control`: readable without a
 * room, with the "not audited" strip, the top bar (back to the demo,
 * language), then the article.
 *
 * Exposes `ChatControlPage`. The title comes from the app dictionaries
 * (`chatControl.title`), so it changes in one line; the article text comes
 * from `features/chat-control`, one complete text per language.
 */
import { buttonClassName, Icon } from '../../components/ui/index.ts';
import { CHAT_CONTROL_CONTENT, ChatControlArticle } from '../../features/chat-control/index.ts';
import { useLanguage } from '../../features/i18n/index.ts';
import { DisclaimerStrip } from '../chrome/DisclaimerStrip.tsx';
import { LanguageSwitch } from '../chrome/LanguageSwitch.tsx';
import { Topbar } from '../chrome/Topbar.tsx';
import { HOME_PATH } from '../routing/routes.ts';
import { Link } from '../routing/Link.tsx';
import { useStrings } from '../strings.ts';

/**
 * Renders the page.
 *
 * @returns The page, its `<main>` holding the article.
 */
export function ChatControlPage() {
  const strings = useStrings().chatControl;
  const { language } = useLanguage();
  const content = CHAT_CONTROL_CONTENT[language];
  const number = new Intl.NumberFormat(language);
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
