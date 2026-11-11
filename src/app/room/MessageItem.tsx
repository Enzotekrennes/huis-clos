/**
 * One entry of the thread: a message in clear, sent or received, or an
 * envelope that was rejected.
 *
 * Exposes `MessageItem` and its props. A sent message sits on the right in
 * an amber-tinted bubble and states its delivery in words and with an icon;
 * a received one sits on the left. A rejected envelope never shows text (it
 * has none): an error-outlined bubble gives the translated reason and says
 * the session goes on. In the intruder's tab, a received message is tagged
 * "Intercepted, meant for Bob": it was encrypted for the target and the
 * relay delivered it here. During a key-theft simulation, the verdict of
 * the attacker adds its tag to the meta line and its pattern beside the
 * bubble (`features/key-theft`). Styles in conversation.css.
 */
import type { ReactNode } from 'react';

import { Icon, type IconName } from '../../components/ui/index.ts';
import type { ConversationMessage, MessageStatus } from '../../features/conversation/index.ts';
import { useStrings } from '../strings.ts';
import { isDisplayableTime } from './room-view.ts';

/** Props of `MessageItem`. */
export interface MessageItemProps {
  /** The entry to show. */
  readonly message: ConversationMessage;
  /** Formats the timestamp as a local time ("14:02"). */
  readonly formatTime: (timestamp: number) => string;
  /**
   * Shown under the bubble (the teaching-mode trace). Wrapped in a region
   * that is not live, so switching the mode on does not read every trace.
   */
  readonly children?: ReactNode;
  /**
   * In the intruder's tab, whom the received messages were really meant for
   * (the target, or a generic name when the tab no longer knows it); `null`
   * in a member's tab.
   */
  readonly interceptedFor?: string | null;
  /**
   * Verdict of the key-theft simulation for this message, which sets the
   * pattern beside the bubble; `null` outside a simulation.
   */
  readonly theftStatus?: 'readable' | 'unreadable' | 'not-evaluated' | null;
  /** Tag added at the end of the meta line (the verdict in words). */
  readonly metaTag?: ReactNode;
}

/** Icon of each delivery state of a sent message. */
const DELIVERY_ICONS: Readonly<Record<Exclude<MessageStatus, 'received' | 'rejected'>, IconName>> =
  {
    pending: 'clock',
    held: 'clock',
    sent: 'check',
    failed: 'alert',
  };

/**
 * Renders the entry with its meta line (author, time, delivery).
 *
 * @returns The entry element.
 */
export function MessageItem({
  message,
  formatTime,
  children,
  interceptedFor = null,
  theftStatus = null,
  metaTag = null,
}: MessageItemProps) {
  const theftClass = theftStatus === null ? '' : ` message--theft-${theftStatus}`;
  const strings = useStrings().room;
  // The sender chooses the timestamp of a received message: a value a Date
  // refuses gets a neutral label instead of crashing the screen.
  const time = isDisplayableTime(message.timestamp) ? (
    <time dateTime={new Date(message.timestamp).toISOString()}>
      {formatTime(message.timestamp)}
    </time>
  ) : (
    <span>{strings.message.unknownTime}</span>
  );
  const separator = (
    <span className="message__separator" aria-hidden="true">
      ·
    </span>
  );

  const extra =
    children === undefined || children === null ? null : (
      <div className="message__extra" aria-live="off">
        {children}
      </div>
    );

  if (message.status === 'rejected') {
    const reason = message.rejection === null ? null : strings.message.rejection[message.rejection];
    return (
      <div className={`message message--received message--rejected${theftClass}`}>
        <p className="message__meta">
          <span>{message.peer}</span>
          {separator}
          {time}
          {metaTag}
        </p>
        <div className="message__bubble">
          <p className="message__rejected-title">
            <Icon name="alert" size="small" />
            <span>
              {reason === null
                ? strings.message.rejectedTitle
                : strings.message.rejectedBecause(reason)}
            </span>
          </p>
          <p className="message__rejected-note">{strings.message.sessionContinues}</p>
        </div>
        {extra}
      </div>
    );
  }

  if (message.direction === 'received') {
    return (
      <div className={`message message--received${theftClass}`}>
        <p className="message__meta">
          <span>{message.peer}</span>
          {separator}
          {time}
          {interceptedFor === null ? null : (
            <span className="message__intercepted">
              <Icon name="eye" size="small" />
              {strings.message.intercepted(interceptedFor)}
            </span>
          )}
          {metaTag}
        </p>
        <div className="message__bubble">{message.text}</div>
        {extra}
      </div>
    );
  }

  // A sent message is never `received`; the mapping only narrows the type.
  const status = message.status === 'received' ? 'sent' : message.status;
  const delivery = strings.message.delivery[status];
  const failure =
    message.status === 'failed' && message.failure !== null
      ? strings.message.failure[message.failure.kind]
      : null;
  return (
    <div className={`message message--sent message--${status}${theftClass}`}>
      <p className="message__meta">
        <span>{strings.thread.you}</span>
        {separator}
        {time}
        <span className="message__delivery">
          <Icon name={DELIVERY_ICONS[status]} size="small" />
          {delivery}
        </span>
        {metaTag}
      </p>
      <div className="message__bubble">{message.text}</div>
      {failure === null ? null : (
        <p className="message__failure">{strings.message.failedBecause(failure)}</p>
      )}
      {extra}
    </div>
  );
}
