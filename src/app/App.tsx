/**
 * Root component of the app: loads the fonts, tokens and global styles,
 * holds the interface language in a `LanguageProvider`, and shows the screen
 * of the current address.
 *
 * Exposes `App`. Addresses (see `routing/routes.ts`): `/` home,
 * `/r/<roomId>` room, `/pourquoi-chat-control` Chat Control page,
 * `/donnees-et-confidentialite` "Data and privacy" page; a malformed
 * room link and any other path get an explicit error page with a way home.
 * The browser tab title follows the screen and the language.
 */
import '../styles/fonts.css';
import '../styles/tokens.css';
import '../styles/global.css';

import { useEffect } from 'react';

import { buttonClassName } from '../components/ui/index.ts';
import { LanguageProvider } from '../features/i18n/index.ts';
import { StatusPage } from './chrome/StatusPage.tsx';
import { HomeScreen } from './home/HomeScreen.tsx';
import { ChatControlPage } from './pages/ChatControlPage.tsx';
import { PrivacyPage } from './pages/PrivacyPage.tsx';
import { RoomScreen } from './room/RoomScreen.tsx';
import { Link } from './routing/Link.tsx';
import { useAppLocation } from './routing/router.ts';
import { HOME_PATH, parseRoute, type Route } from './routing/routes.ts';
import { useStrings } from './strings.ts';

/**
 * Root of the React tree.
 *
 * @returns The screen of the current address inside the language provider.
 */
export function App() {
  return (
    <LanguageProvider>
      <CurrentScreen />
    </LanguageProvider>
  );
}

/**
 * Picks the screen of the current address and titles the browser tab.
 *
 * @returns The screen.
 * @remarks Sets `document.title` when the screen or the language changes.
 */
function CurrentScreen() {
  const strings = useStrings();
  const location = useAppLocation();
  const route = parseRoute(location.pathname);
  const title = documentTitle(route, strings.documentTitle);

  useEffect(() => {
    document.title = title;
  }, [title]);

  switch (route.name) {
    case 'home':
      return <HomeScreen />;
    case 'room':
      // Keyed by room: another room starts from a clean state.
      return (
        <RoomScreen
          key={route.roomId}
          roomId={route.roomId}
          roomCreated={location.state.roomCreated === true}
        />
      );
    case 'chat-control':
      return <ChatControlPage />;
    case 'privacy':
      return <PrivacyPage />;
    case 'invalid-room':
      return <ErrorPage kind="invalidRoom" />;
    case 'not-found':
      return <ErrorPage kind="notFound" />;
  }
}

/**
 * Title of the browser tab for a route.
 *
 * @param route - Current route.
 * @param titles - Tab titles of the current language.
 * @returns The title.
 */
function documentTitle(
  route: Route,
  titles: ReturnType<typeof useStrings>['documentTitle'],
): string {
  switch (route.name) {
    case 'home':
      return titles.home;
    case 'room':
      return titles.room;
    case 'chat-control':
      return titles.chatControl;
    case 'privacy':
      return titles.privacy;
    case 'invalid-room':
      return titles.invalidRoom;
    case 'not-found':
      return titles.error;
  }
}

/** Props of `ErrorPage`. */
interface ErrorPageProps {
  /** Which address problem to explain. */
  readonly kind: 'invalidRoom' | 'notFound';
}

/**
 * Page of an address that leads nowhere, with the way back home.
 *
 * @returns A status page.
 */
function ErrorPage({ kind }: ErrorPageProps) {
  const strings = useStrings().errors;
  return (
    <StatusPage
      title={strings[kind].title}
      icon="alert"
      tone="warning"
      actions={
        <Link className={buttonClassName({ variant: 'primary' })} to={HOME_PATH}>
          {strings.home}
        </Link>
      }
    >
      <p>{strings[kind].text}</p>
    </StatusPage>
  );
}
