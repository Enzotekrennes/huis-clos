/**
 * Top of the conversation screen: the one-line "not audited" strip, then the
 * header with "You are Alice", the correspondent's presence, the language
 * selector and the "More" menu (Chat Control link, leave the room).
 *
 * Exposes `RoomHeader` and its props. Follows the breakpoints of
 * docs/design.md: the Chat Control link sits in the strip from 1024 px and in
 * the menu below; under 640 px the strip and the identity shorten and the
 * language selector moves into the menu. With two other participants or
 * more, a native picker replaces the presence line and chooses the
 * conversation shown. Slots of later features (teaching
 * mode switch, verification status, key theft) are deliberately absent until
 * those features exist: no control is shown that does nothing.
 */
import { useId } from 'react';
import type { RefObject } from 'react';

import { DisclosureMenu, Icon } from '../../components/ui/index.ts';
import { DisclaimerStrip } from '../chrome/DisclaimerStrip.tsx';
import { LanguageSwitch } from '../chrome/LanguageSwitch.tsx';
import { Topbar } from '../chrome/Topbar.tsx';
import { QUERY_FROM_SMALL, useMediaQuery } from '../chrome/useMediaQuery.ts';
import { CHAT_CONTROL_PATH } from '../routing/routes.ts';
import { Link } from '../routing/Link.tsx';
import { useStrings } from '../strings.ts';
import type { SelectedPeer } from './room-view.ts';

/** Props of `RoomHeader`. */
export interface RoomHeaderProps {
  /** Pseudo of this tab. */
  readonly pseudo: string;
  /** The correspondent, or `null` while nobody else is in the room. */
  readonly peer: SelectedPeer | null;
  /** Every other participant; from two of them a picker replaces the presence line. */
  readonly others: readonly SelectedPeer[];
  /** Shows the conversation with another correspondent. */
  readonly onChoosePeer: (pseudo: string) => void;
  /** Opens the "Leave the room" confirmation. */
  readonly onLeave: () => void;
  /** Reference to the "More" button, so the leave dialog can give focus back to it. */
  readonly menuToggleRef: RefObject<HTMLButtonElement | null>;
}

/**
 * Renders the strip and the header.
 *
 * @returns The two bars, in reading order.
 */
export function RoomHeader({
  pseudo,
  peer,
  others,
  onChoosePeer,
  onLeave,
  menuToggleRef,
}: RoomHeaderProps) {
  const strings = useStrings();
  const wide = useMediaQuery(QUERY_FROM_SMALL, true);
  const pickerId = useId();
  const presence =
    peer === null
      ? strings.room.presence.alone
      : peer.online
        ? strings.room.presence.online(peer.pseudo)
        : strings.room.presence.offline(peer.pseudo);

  return (
    <>
      <DisclaimerStrip />
      <Topbar
        tools={
          <>
            {wide ? <LanguageSwitch /> : null}
            <DisclosureMenu label={strings.room.menu.label} toggleRef={menuToggleRef}>
              {wide ? null : <LanguageSwitch />}
              <Link className="hide-on-desktop" to={CHAT_CONTROL_PATH}>
                <Icon name="link" />
                {strings.chatControl.link}
              </Link>
              <button type="button" className="menu-item--danger" onClick={onLeave}>
                <Icon name="exit" />
                {strings.room.menu.leave}
              </button>
            </DisclosureMenu>
          </>
        }
      >
        <div className="room-who">
          <span className="room-who__self">
            <span className="only-from-small">{strings.room.youAre} </span>
            <b>{pseudo}</b>
          </span>
          <span aria-hidden="true">·</span>
          {others.length >= 2 && peer !== null ? (
            <span
              className={`room-who__presence${peer.online ? ' room-who__presence--online' : ''}`}
            >
              <label className="visually-hidden" htmlFor={pickerId}>
                {strings.room.peerPicker.label}
              </label>
              <select
                id={pickerId}
                className="room-who__picker"
                value={peer.pseudo}
                onChange={(event) => {
                  onChoosePeer(event.target.value);
                }}
              >
                {others.map((other) => (
                  <option key={other.pseudo} value={other.pseudo}>
                    {other.online
                      ? strings.room.peerPicker.online(other.pseudo)
                      : strings.room.peerPicker.offline(other.pseudo)}
                  </option>
                ))}
              </select>
            </span>
          ) : (
            <span
              className={`room-who__presence${peer?.online === true ? ' room-who__presence--online' : ''}`}
            >
              {presence}
            </span>
          )}
        </div>
      </Topbar>
    </>
  );
}
