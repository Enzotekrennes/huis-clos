/**
 * Top of the conversation screen: the one-line "not audited" strip, then the
 * header with "You are Alice", the correspondent's presence, the language
 * selector and the "More" menu (Chat Control link, leave the room).
 *
 * Exposes `RoomHeader` and its props. Follows the breakpoints of
 * docs/design.md: the Chat Control link sits in the strip from 1024 px and in
 * the menu below; under 640 px the strip and the identity shorten and the
 * language selector and the teaching-mode switch move into the menu. While
 * the tab is not connected to the relay, presence is shown as unknown, in
 * words. With two other participants or
 * more, a native picker replaces the presence line and chooses the
 * conversation shown. Slots of later features (teaching
 * mode switch, verification status, key theft) are deliberately absent until
 * those features exist: no control is shown that does nothing.
 */
import { useId } from 'react';
import type { RefObject } from 'react';

import { DisclosureMenu, Icon, Switch } from '../../components/ui/index.ts';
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
  /**
   * Whether this tab is connected to the relay. While it is not, the presence
   * of the others is unknown and is said so, instead of a stale "online".
   */
  readonly connected: boolean;
  /** Whether the teaching mode is on. */
  readonly pedagogy: boolean;
  /** Switches the teaching mode. */
  readonly onPedagogyChange: (on: boolean) => void;
}

/** Presence of a correspondent as this tab can tell it. */
type Presence = 'online' | 'offline' | 'unknown';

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
  connected,
  pedagogy,
  onPedagogyChange,
}: RoomHeaderProps) {
  const strings = useStrings();
  const wide = useMediaQuery(QUERY_FROM_SMALL, true);
  const pickerId = useId();
  /**
   * Presence of a correspondent, unknown while this tab is not connected.
   *
   * @param other - Correspondent.
   * @returns Their presence.
   */
  const presenceOf = (other: SelectedPeer): Presence =>
    !connected ? 'unknown' : other.online ? 'online' : 'offline';
  const peerPresence = peer === null ? 'offline' : presenceOf(peer);
  const presence =
    peer === null ? strings.room.presence.alone : strings.room.presence[peerPresence](peer.pseudo);
  const presenceClass = `room-who__presence room-who__presence--${peerPresence}`;
  const pedagogySwitch = (
    <Switch label={strings.pedagogy.toggle} checked={pedagogy} onChange={onPedagogyChange} />
  );

  return (
    <>
      <DisclaimerStrip />
      <Topbar
        tools={
          <>
            {wide ? pedagogySwitch : null}
            {wide ? <LanguageSwitch /> : null}
            <DisclosureMenu label={strings.room.menu.label} toggleRef={menuToggleRef}>
              {wide ? null : pedagogySwitch}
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
            <span className={presenceClass}>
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
                    {strings.room.peerPicker[presenceOf(other)](other.pseudo)}
                  </option>
                ))}
              </select>
            </span>
          ) : (
            <span className={presenceClass}>{presence}</span>
          )}
        </div>
      </Topbar>
    </>
  );
}
