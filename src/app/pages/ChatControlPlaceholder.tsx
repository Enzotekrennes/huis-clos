/**
 * Provisional page at `/pourquoi-chat-control`: the address already works,
 * so the links of the demo and of the video lead somewhere, and the article
 * (T21) will replace this content.
 *
 * Exposes `ChatControlPlaceholder`. Says plainly that the page is being
 * written and leads back to the demo.
 */
import { buttonClassName } from '../../components/ui/index.ts';
import { StatusPage } from '../chrome/StatusPage.tsx';
import { HOME_PATH } from '../routing/routes.ts';
import { Link } from '../routing/Link.tsx';
import { useStrings } from '../strings.ts';

/**
 * Renders the provisional page.
 *
 * @returns A status page with the title of the article.
 */
export function ChatControlPlaceholder() {
  const strings = useStrings().chatControl;
  return (
    <StatusPage
      title={strings.title}
      withChatControlLink={false}
      actions={
        <Link className={buttonClassName({ variant: 'secondary' })} to={HOME_PATH}>
          {strings.back}
        </Link>
      }
    >
      <p>{strings.pending}</p>
    </StatusPage>
  );
}
