/**
 * The connection of the tab to the relay, as the conversation screen shows
 * it: a banner under the header while the tab is not online, and a hidden
 * status region that announces each change of state once.
 *
 * Exposes `ConnectionBanner` and `ConnectionAnnouncer`. The banner never
 * covers the thread (it sits above it in the page flow) and counts down to
 * the next attempt; the countdown is not announced, only the state change.
 */
import { useEffect, useState } from 'react';

import { Banner } from '../../components/ui/index.ts';
import type { EngineConnection } from '../../features/conversation/index.ts';
import { useLanguage } from '../../features/i18n/index.ts';
import { useStrings } from '../strings.ts';

/** How often the countdown to the next attempt is refreshed, in milliseconds. */
const COUNTDOWN_TICK_MS = 250;

/** Milliseconds in a second. */
const MS_PER_SECOND = 1000;

/**
 * Seconds left before a retry, counting down from `delayMs`.
 *
 * @param delayMs - Delay announced by the engine, in milliseconds.
 * @returns Whole seconds left, never negative.
 * @remarks Runs an interval timer while mounted.
 */
function useSecondsLeft(delayMs: number): number {
  const [secondsLeft, setSecondsLeft] = useState(() => Math.ceil(delayMs / MS_PER_SECOND));
  useEffect(() => {
    const startedAt = performance.now();
    const timer = window.setInterval(() => {
      const left = delayMs - (performance.now() - startedAt);
      setSecondsLeft(Math.max(0, Math.ceil(left / MS_PER_SECOND)));
    }, COUNTDOWN_TICK_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [delayMs]);
  return secondsLeft;
}

/** Props of `ReconnectingBanner`. */
interface ReconnectingBannerProps {
  /** The `reconnecting` state of the engine. */
  readonly connection: Extract<EngineConnection, { status: 'reconnecting' }>;
}

/**
 * Warning banner of a lost connection, with its cause and the countdown.
 *
 * @returns The banner.
 */
function ReconnectingBanner({ connection }: ReconnectingBannerProps) {
  const strings = useStrings().room.connection;
  const number = new Intl.NumberFormat(useLanguage().language);
  const secondsLeft = useSecondsLeft(connection.retryInMs);
  return (
    <Banner tone="warning" icon="retry" title={strings.reconnectingTitle}>
      <p>
        {strings.causes[connection.cause]}{' '}
        {strings.retryIn(number.format(secondsLeft), number.format(connection.attempt))}
      </p>
      <p>{strings.keepNote}</p>
    </Banner>
  );
}

/** Props of `ConnectionBanner` and `ConnectionAnnouncer`. */
export interface ConnectionProps {
  /** Connection state of the engine; `null` before the engine is attached. */
  readonly connection: EngineConnection | null;
}

/**
 * Shows where the connection stands while the tab is not online.
 *
 * @returns An info banner while starting or connecting, a warning banner
 *   while waiting to reconnect, nothing once online or closed.
 */
export function ConnectionBanner({ connection }: ConnectionProps) {
  const strings = useStrings().room.connection;
  const starting = <Banner tone="info" icon="key" title={strings.starting} />;
  if (connection === null) {
    return starting;
  }
  switch (connection.status) {
    case 'idle':
    case 'starting':
      return starting;
    case 'connecting':
      return <Banner tone="info" icon="server" title={strings.connecting} />;
    case 'reconnecting':
      // Keyed by attempt: each retry restarts its own countdown.
      return <ReconnectingBanner key={connection.attempt} connection={connection} />;
    case 'online':
    case 'closed':
      return null;
  }
}

/**
 * Hidden status region that announces each change of connection state in
 * one short sentence (not the countdown, which changes every second).
 *
 * @returns A visually hidden `role="status"` paragraph.
 */
export function ConnectionAnnouncer({ connection }: ConnectionProps) {
  const strings = useStrings().room.connection.announce;
  const status = connection?.status ?? 'starting';
  const text =
    status === 'online'
      ? strings.online
      : status === 'reconnecting'
        ? strings.reconnecting
        : status === 'connecting'
          ? strings.connecting
          : status === 'closed'
            ? ''
            : strings.starting;
  return (
    <p className="visually-hidden" role="status">
      {text}
    </p>
  );
}
