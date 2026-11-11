/**
 * Layout shared by the home page and the room entry screen: top bar with the
 * language selector, a centred column with the promise and the long "not
 * audited" warning, the screen's own steps, then "what the demo shows" and
 * the footer (links to the Chat Control and "Data and privacy" pages).
 *
 * Exposes `HomeLayout` and its props. The only layout without the one-line
 * warning strip: the warning is given here in its long form, as a card under
 * the title (docs/design.md, screen 1).
 */
import type { ReactNode } from 'react';

import { Card, Icon } from '../../components/ui/index.ts';
import { LanguageSwitch } from '../chrome/LanguageSwitch.tsx';
import { Topbar } from '../chrome/Topbar.tsx';
import { CHAT_CONTROL_PATH, PRIVACY_PATH } from '../routing/routes.ts';
import { Link } from '../routing/Link.tsx';
import { useStrings } from '../strings.ts';
import './home.css';

/** Props of `HomeLayout`. */
export interface HomeLayoutProps {
  /** Steps of the screen, under the warning card. */
  readonly children: ReactNode;
}

/**
 * Renders the page frame around the screen's steps.
 *
 * @returns Header, main column, showcase section and footer.
 */
export function HomeLayout({ children }: HomeLayoutProps) {
  const strings = useStrings();
  const { showcase, footer } = strings.home;
  return (
    <div className="home">
      <Topbar tools={<LanguageSwitch />} />
      <main className="home__main">
        <h1 className="home__title">{strings.home.title}</h1>
        <p className="home__lede">{strings.home.lede}</p>
        <Card tone="warning" role="note">
          <p className="home__warning-title">{strings.disclaimer.title}</p>
          <p className="home__warning-text">{strings.disclaimer.details}</p>
        </Card>
        {children}
      </main>
      <section className="showcase" aria-labelledby="showcase-title">
        <div className="showcase__inner">
          <h2 className="showcase__title" id="showcase-title">
            {showcase.title}
          </h2>
          <div className="showcase__item">
            <Icon name="key" />
            <h3>{showcase.perMessageKey.title}</h3>
            <p>{showcase.perMessageKey.text}</p>
          </div>
          <div className="showcase__item showcase__item--relay">
            <Icon name="server" />
            <h3>{showcase.serverView.title}</h3>
            <p>{showcase.serverView.text}</p>
          </div>
          <div className="showcase__item">
            <Icon name="shield-check" />
            <h3>{showcase.verify.title}</h3>
            <p>{showcase.verify.text}</p>
          </div>
        </div>
      </section>
      <footer className="home__footer">
        <Link to={CHAT_CONTROL_PATH}>{strings.chatControl.link}</Link>
        <Link to={PRIVACY_PATH}>{strings.privacy.link}</Link>
        <span>{footer.license}</span>
        <span>{footer.privacy}</span>
      </footer>
    </div>
  );
}
