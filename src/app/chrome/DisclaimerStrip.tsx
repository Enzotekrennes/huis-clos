/**
 * The one-line "educational project, not audited" strip shown on top of
 * every screen except the home page, which gives the long version.
 *
 * Exposes `DisclaimerStrip` and its props. Full sentence from 640 px, short
 * version below (docs/design.md); from 1024 px the strip also carries the
 * link to the Chat Control page.
 */
import { Notice } from '../../components/ui/index.ts';
import { CHAT_CONTROL_PATH } from '../routing/routes.ts';
import { Link } from '../routing/Link.tsx';
import { useStrings } from '../strings.ts';

/** Props of `DisclaimerStrip`. */
export interface DisclaimerStripProps {
  /** Whether to show the Chat Control link (not on the Chat Control page itself). */
  readonly withChatControlLink?: boolean;
}

/**
 * Renders the strip in the current language.
 *
 * @returns The warning strip.
 */
export function DisclaimerStrip({ withChatControlLink = true }: DisclaimerStripProps) {
  const strings = useStrings();
  return (
    <Notice
      trailing={
        withChatControlLink ? (
          <Link className="only-desktop" to={CHAT_CONTROL_PATH}>
            {strings.chatControl.link}
          </Link>
        ) : undefined
      }
    >
      <span className="only-from-small">{strings.disclaimer.text}</span>
      <span className="only-below-small">{strings.disclaimer.short}</span>
    </Notice>
  );
}
