/**
 * The connection of the tab to the relay, as the room screens show it: a
 * banner while the tab is not online, and a hidden status region that
 * announces each change of state once.
 *
 * Exposes `ConnectionBanner`, `OutageBanner`, `ConnectionAnnouncer`,
 * `outageOf` and `quotaResumeText`. While the engine waits to reconnect, the
 * banner tells one of three outages, from the engine's own diagnosis:
 * - daily quota of the free hosting used up: when the relay comes back, in
 *   the visitor's time zone with "00:00 UTC", no countdown, "Try again now";
 * - automatic attempts going on: the cause, the countdown and the attempt
 *   number, "Try again"; the quota is never mentioned;
 * - automatic attempts stopped: said in words, "Try again", never an
 *   infinite delay.
 * The banner never covers the thread (it sits above it in the page flow);
 * the countdown is not announced, only the change of state.
 */
import { useEffect, useState } from 'react';

import { Banner, Button } from '../../components/ui/index.ts';
import type { EngineConnection } from '../../features/conversation/index.ts';
import { useLanguage } from '../../features/i18n/index.ts';
import type { AppStrings } from '../strings.fr.ts';
import { useStrings } from '../strings.ts';

/** How often the countdown to the next attempt is refreshed, in milliseconds. */
const COUNTDOWN_TICK_MS = 250;

/** Milliseconds in a second. */
const MS_PER_SECOND = 1000;

/** The `reconnecting` state of the engine. */
type Reconnecting = Extract<EngineConnection, { status: 'reconnecting' }>;

/**
 * What an outage is, for the interface.
 *
 * - `quota`: the daily quota of the free hosting is used up;
 * - `paused`: the automatic attempts stopped (attempt cap, or no planned
 *   attempt), whatever the diagnosis besides the quota;
 * - `retrying`: an automatic attempt is planned after a finite delay.
 */
export type Outage = 'quota' | 'paused' | 'retrying';

/**
 * Classifies a `reconnecting` state.
 *
 * @param connection - State of the engine.
 * @returns The kind of outage to show.
 */
export function outageOf(connection: Reconnecting): Outage {
  if (connection.diagnosis === 'quota-exceeded') {
    return 'quota';
  }
  // A delay that is not a finite number of milliseconds means no attempt is
  // planned: shown as a pause, never as "in ∞ s" or "in NaN s".
  return connection.paused === true || !Number.isFinite(connection.retryInMs)
    ? 'paused'
    : 'retrying';
}

/**
 * When the relay comes back after a quota pause, for the visitor.
 *
 * @param resumesAt - Instant of the daily reset, in Unix milliseconds;
 *   `null` (or not a valid date) when the engine did not give it.
 * @param language - Interface language, for the time format.
 * @param strings - Connection texts.
 * @returns "01:00, local time (00:00 UTC)", or "00:00 UTC" alone.
 */
export function quotaResumeText(
  resumesAt: number | null,
  language: string,
  strings: AppStrings['room']['connection'],
): string {
  if (resumesAt === null || !Number.isFinite(resumesAt)) {
    return strings.quota.resumesUtc;
  }
  const time = new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit' }).format(
    resumesAt,
  );
  return strings.quota.resumesAt(time);
}

/**
 * Seconds left before a retry, counting down from `delayMs`.
 *
 * @param delayMs - Delay announced by the engine, in milliseconds; finite.
 * @returns Whole seconds left, never negative.
 * @remarks Runs an interval timer while mounted.
 */
function useSecondsLeft(delayMs: number): number {
  const [secondsLeft, setSecondsLeft] = useState(() =>
    Math.max(0, Math.ceil(delayMs / MS_PER_SECOND)),
  );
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

/** Props of `Countdown`. */
interface CountdownProps {
  /** Delay before the attempt, in milliseconds; finite. */
  readonly delayMs: number;
  /** Number of the attempt, already formatted. */
  readonly attempt: string;
}

/**
 * "Next attempt in 4 s (attempt 2)."
 *
 * @returns The sentence, refreshed as time passes.
 */
function Countdown({ delayMs, attempt }: CountdownProps) {
  const strings = useStrings().room.connection;
  const number = new Intl.NumberFormat(useLanguage().language);
  const secondsLeft = useSecondsLeft(delayMs);
  return <>{strings.retryIn(number.format(secondsLeft), attempt)}</>;
}

/** Props of `OutageBanner`. */
export interface OutageBannerProps {
  /** The `reconnecting` state of the engine. */
  readonly connection: Reconnecting;
  /** Asks for an attempt now; the button is left out without it. */
  readonly onRetry?: () => void;
}

/**
 * Banner of an outage: daily quota, attempts going on, or attempts stopped.
 *
 * @returns The banner.
 */
export function OutageBanner({ connection, onRetry }: OutageBannerProps) {
  const allStrings = useStrings();
  const strings = allStrings.room.connection;
  const { language } = useLanguage();
  const number = new Intl.NumberFormat(language);
  const outage = outageOf(connection);
  const retry =
    onRetry === undefined || connection.canRetryNow === false ? undefined : (
      <Button variant="secondary" icon="retry" onClick={onRetry}>
        {outage === 'quota' ? strings.retryNow : strings.retry}
      </Button>
    );

  if (outage === 'quota') {
    return (
      <Banner tone="warning" icon="clock" title={strings.quota.title} actions={retry}>
        <p>
          {strings.quota.text(quotaResumeText(connection.resumesAt ?? null, language, strings))}
        </p>
      </Banner>
    );
  }
  const cause =
    connection.diagnosis === 'relay-unreachable'
      ? strings.unreachable
      : strings.causes[connection.cause];
  return (
    <Banner tone="warning" icon="retry" title={strings.reconnectingTitle} actions={retry}>
      <p>
        {cause}{' '}
        {outage === 'paused' ? (
          strings.paused
        ) : (
          <Countdown delayMs={connection.retryInMs} attempt={number.format(connection.attempt)} />
        )}
      </p>
      <p>{strings.keepNote}</p>
    </Banner>
  );
}

/** Props of `ConnectionBanner` and `ConnectionAnnouncer`. */
export interface ConnectionProps {
  /** Connection state of the engine; `null` before the engine is attached. */
  readonly connection: EngineConnection | null;
  /** Asks for a connection attempt now ("Try again"). */
  readonly onRetry?: () => void;
}

/**
 * Shows where the connection stands while the tab is not online.
 *
 * @returns An info banner while starting or connecting, an outage banner
 *   while waiting to reconnect, nothing once online or closed.
 */
export function ConnectionBanner({ connection, onRetry }: ConnectionProps) {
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
      // Keyed by attempt and outage: each retry restarts its own countdown.
      return (
        <OutageBanner
          key={`${String(connection.attempt)}/${outageOf(connection)}`}
          connection={connection}
          {...(onRetry === undefined ? {} : { onRetry })}
        />
      );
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
  let text: string;
  switch (connection?.status ?? 'starting') {
    case 'online':
      text = strings.online;
      break;
    case 'connecting':
      text = strings.connecting;
      break;
    case 'closed':
      text = '';
      break;
    case 'reconnecting': {
      const outage = connection?.status === 'reconnecting' ? outageOf(connection) : 'retrying';
      text =
        outage === 'quota'
          ? strings.quota
          : outage === 'paused'
            ? strings.paused
            : strings.reconnecting;
      break;
    }
    default:
      text = strings.starting;
  }
  return (
    <p className="visually-hidden" role="status">
      {text}
    </p>
  );
}
