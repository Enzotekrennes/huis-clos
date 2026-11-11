/**
 * The scrolling thread of the conversation: messages oldest first, an empty
 * state with the next step, and the "waiting for someone" state with the room
 * link while nobody else has entered.
 *
 * Exposes `MessageThread` and its props. New entries are announced through a
 * polite `log` region (additions only, not delivery updates). The thread
 * follows the newest message as long as the visitor has not scrolled up to
 * read older ones; a message the visitor sends always brings it back down.
 * Once scrolled, the top edge fades to say "there is more above".
 *
 * Each session opening (X3DH) gets its event card before the message that
 * opened it. In teaching mode, every message gets its trace disclosure and
 * each turn of the Diffie-Hellman ratchet its marker (`features/pedagogy`).
 *
 * During a key-theft simulation of this conversation (`theft`), each entry
 * shows the attacker's verdict as the store gives it, the separator stands
 * before the first entry that appeared after the theft, and the two healing
 * moments stand before the messages the store names (`features/key-theft`).
 */
import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import type { UIEvent } from 'react';

import { Card } from '../../components/ui/index.ts';
import type { ConversationMessage } from '../../features/conversation/index.ts';
import type { KeyTheftState } from '../../features/key-theft/index.ts';
import { AttackerTraceDisclosure } from '../../features/key-theft/AttackerTraceDisclosure.tsx';
import {
  RecoveryMark,
  TheftNote,
  TheftSeparator,
  TheftTag,
} from '../../features/key-theft/TheftMarks.tsx';
import { useLanguage } from '../../features/i18n/index.ts';
import {
  MessageTraceDisclosure,
  RatchetTurn,
  SessionOpening,
  ratchetTurnOf,
} from '../../features/pedagogy/index.ts';
import { useStrings } from '../strings.ts';
import { MessageItem } from './MessageItem.tsx';
import { isDisplayableTime, type SelectedPeer } from './room-view.ts';
import { RoomLink } from './RoomLink.tsx';

/**
 * Distance from the bottom, in pixels, under which the visitor counts as
 * reading the latest messages: about one line of text, so a stray wheel tick
 * does not stop the thread from following new messages.
 */
const FOLLOW_THRESHOLD_PX = 48;

/** Props of `MessageThread`. */
export interface MessageThreadProps {
  /** Room identifier, for the link shown while waiting for a correspondent. */
  readonly roomId: string;
  /** The correspondent, or `null` while nobody else is in the room. */
  readonly peer: SelectedPeer | null;
  /** Entries of the conversation, oldest first. */
  readonly messages: readonly ConversationMessage[];
  /** Pseudo of this tab, named in the session opening and the ratchet turns. */
  readonly self: string;
  /** Whether the teaching mode is on. */
  readonly pedagogy: boolean;
  /**
   * Keys (`messageKey`) of the entries whose disclosures start open: the
   * latest message and the session opening when the mode is switched on.
   */
  readonly openTraces: ReadonlySet<string>;
  /**
   * In the intruder's tab, whom the received messages were meant for;
   * `null` in a member's tab.
   */
  readonly interceptedFor?: string | null;
  /**
   * The key-theft simulation of this very conversation, read from the store
   * at this render; `null` outside one (or for another conversation).
   */
  readonly theft?: Extract<KeyTheftState, { status: 'stolen' }> | null;
}

/**
 * Stable key of a thread entry (identifiers are unique per direction).
 *
 * @param message - Entry of the conversation.
 * @returns `direction/id`.
 */
export function messageKey(message: ConversationMessage): string {
  return `${message.direction}/${message.id}`;
}

/**
 * Renders the thread and keeps it scrolled to the newest message.
 *
 * @returns The scroll container.
 */
export function MessageThread({
  roomId,
  peer,
  messages,
  self,
  pedagogy,
  openTraces,
  interceptedFor = null,
  theft = null,
}: MessageThreadProps) {
  const allStrings = useStrings();
  const strings = allStrings.room.thread;
  const pedagogyStrings = allStrings.pedagogy;
  const { language } = useLanguage();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const [scrolled, setScrolled] = useState(false);
  const timeFormat = new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit' });
  const numberFormat = new Intl.NumberFormat(language);
  const formatNumber = (value: number) => numberFormat.format(value);
  const theftStrings = allStrings.keyTheft;
  // Verdicts by `messageKey`; rebuilt at each render from the store's state.
  const verdicts = new Map(
    (theft?.messages ?? []).map((entry) => [`${entry.direction}/${entry.id}`, entry]),
  );
  const firstAfterTheft = theft?.messages.find((entry) => entry.period === 'after-theft') ?? null;
  const theftTime =
    theft === null
      ? ''
      : isDisplayableTime(theft.stolenAt)
        ? timeFormat.format(theft.stolenAt)
        : allStrings.room.message.unknownTime;
  const theftSeparator =
    theft === null ? null : <TheftSeparator time={theftTime} strings={theftStrings} />;
  const last = messages.at(-1);
  // Identity of the newest entry: a delivery update of the same message must
  // not pull the thread down again.
  const lastKey = last === undefined ? null : messageKey(last);
  const lastIsSent = last?.direction === 'sent';

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null || lastKey === null) {
      return;
    }
    if (followRef.current || lastIsSent) {
      scroller.scrollTop = scroller.scrollHeight;
      followRef.current = true;
    }
  }, [lastKey, lastIsSent]);

  /**
   * Remembers whether the visitor is reading the bottom of the thread.
   *
   * @param event - Scroll of the thread.
   */
  function handleScroll(event: UIEvent<HTMLDivElement>): void {
    const scroller = event.currentTarget;
    const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    followRef.current = distance < FOLLOW_THRESHOLD_PX;
    setScrolled(scroller.scrollTop > 0);
  }

  return (
    <div
      className={`thread${scrolled ? ' thread--scrolled' : ''}`}
      ref={scrollerRef}
      onScroll={handleScroll}
    >
      <div className="thread__inner">
        {peer === null ? (
          <Card className="thread__empty" icon="clock">
            <h2 className="thread__empty-title">{strings.waitingTitle}</h2>
            <p>{strings.waitingText}</p>
            <RoomLink roomId={roomId} withHelp={false} />
          </Card>
        ) : messages.length === 0 ? (
          <Card className="thread__empty" icon="lock">
            <h2 className="thread__empty-title">{strings.emptyTitle}</h2>
            <p>{strings.emptyText}</p>
            {peer.online ? null : <p>{strings.peerOffline(peer.pseudo)}</p>}
          </Card>
        ) : null}
        <div
          className="thread__log"
          role="log"
          aria-label={strings.label}
          aria-relevant="additions"
        >
          {messages.map((message) => {
            const key = messageKey(message);
            const turn = pedagogy ? ratchetTurnOf(message) : null;
            const verdict = verdicts.get(key);
            const isFirstAfterTheft =
              firstAfterTheft !== null &&
              `${firstAfterTheft.direction}/${firstAfterTheft.id}` === key;
            const recovery =
              theft === null
                ? null
                : message.direction === 'sent' && theft.recovery.victimMessageId === message.id
                  ? 'victim'
                  : message.direction === 'received' && theft.recovery.peerMessageId === message.id
                    ? 'peer'
                    : null;
            return (
              <Fragment key={key}>
                {isFirstAfterTheft ? theftSeparator : null}
                {recovery === null || peer === null ? null : (
                  <RecoveryMark kind={recovery} peer={peer.pseudo} strings={theftStrings} />
                )}
                {message.trace.keyAgreement === null ? null : (
                  <SessionOpening
                    message={message}
                    self={self}
                    time={
                      isDisplayableTime(message.timestamp)
                        ? timeFormat.format(message.timestamp)
                        : allStrings.room.message.unknownTime
                    }
                    pedagogy={pedagogy}
                    defaultOpen={openTraces.has(`session/${key}`)}
                    formatNumber={formatNumber}
                    strings={pedagogyStrings}
                  />
                )}
                {turn === null ? null : (
                  <RatchetTurn
                    who={turn === 'self' ? self : message.peer}
                    strings={pedagogyStrings}
                  />
                )}
                <MessageItem
                  message={message}
                  formatTime={(timestamp) => timeFormat.format(timestamp)}
                  interceptedFor={interceptedFor}
                  theftStatus={verdict?.verdict.status ?? null}
                  metaTag={
                    verdict === undefined ? null : (
                      <TheftTag verdict={verdict.verdict} strings={theftStrings} />
                    )
                  }
                >
                  {verdict === undefined ? null : (
                    <TheftNote verdict={verdict.verdict} strings={theftStrings} />
                  )}
                  {pedagogy ? (
                    <MessageTraceDisclosure
                      message={message}
                      defaultOpen={openTraces.has(key)}
                      rejectionText={
                        message.rejection === null
                          ? null
                          : allStrings.room.message.rejection[message.rejection]
                      }
                      formatNumber={formatNumber}
                      strings={pedagogyStrings}
                    />
                  ) : null}
                  {pedagogy && verdict?.trace != null ? (
                    <AttackerTraceDisclosure
                      trace={verdict.trace}
                      strings={theftStrings}
                      pedagogyStrings={pedagogyStrings}
                      formatNumber={formatNumber}
                    />
                  ) : null}
                </MessageItem>
              </Fragment>
            );
          })}
          {theft !== null && firstAfterTheft === null ? theftSeparator : null}
        </div>
      </div>
    </div>
  );
}
