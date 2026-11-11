/**
 * Outage states of the connection, with states built by hand, in French and
 * in English: daily quota (resume time in the visitor's time zone with
 * 00:00 UTC, no countdown, "Try again now", sending suspended), relay
 * unreachable with attempts going on (countdown and attempt, never the
 * quota), attempts stopped (said in words, never an infinite delay), cause
 * unknown, and the same states on the room entry screen. No screen may show
 * "∞" or "NaN".
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EngineConnection } from '../../features/conversation/index.ts';
import { LANGUAGE_STORAGE_KEY, LanguageProvider } from '../../features/i18n/index.ts';
import { Composer, EMPTY_DRAFT } from './Composer.tsx';
import { ConnectionBanner, quotaResumeText } from './ConnectionStatus.tsx';
import { RoomScreen } from './RoomScreen.tsx';
import { STRINGS_EN } from '../strings.en.ts';
import { STRINGS_FR } from '../strings.fr.ts';
import { fakeEngineFactory } from './test-support.ts';

/** A valid room identifier. */
const ROOM_ID = 'IeICPRuCyUkmLY-SatAD_Q';

/** Next daily reset of the test, 00:00 UTC. */
const RESET = Date.UTC(2026, 10, 12, 0, 0);

/** Reconnecting states of the test, by name. */
const STATES = {
  quota: {
    status: 'reconnecting',
    attempt: 1,
    retryInMs: RESET - Date.UTC(2026, 10, 11, 20, 0),
    cause: 'connect-failed',
    diagnosis: 'quota-exceeded',
    paused: true,
    resumesAt: RESET,
    canRetryNow: true,
  },
  retrying: {
    status: 'reconnecting',
    attempt: 2,
    retryInMs: 4000,
    cause: 'connect-failed',
    diagnosis: 'relay-unreachable',
    paused: false,
    resumesAt: null,
    canRetryNow: true,
  },
  paused: {
    status: 'reconnecting',
    attempt: 9,
    retryInMs: Infinity,
    cause: 'connect-failed',
    diagnosis: 'relay-unreachable',
    paused: true,
    resumesAt: null,
    canRetryNow: true,
  },
  unknown: {
    status: 'reconnecting',
    attempt: 1,
    retryInMs: 2000,
    cause: 'connection-lost',
    diagnosis: 'unknown',
    paused: false,
    resumesAt: null,
    canRetryNow: true,
  },
  unknownPaused: {
    status: 'reconnecting',
    attempt: 9,
    retryInMs: Infinity,
    cause: 'connection-lost',
    diagnosis: 'unknown',
    paused: true,
    resumesAt: null,
    canRetryNow: true,
  },
  // Not paused, yet no finite delay: shown as a pause, never as NaN.
  noDelay: {
    status: 'reconnecting',
    attempt: 3,
    retryInMs: Number.NaN,
    cause: 'connect-failed',
  },
} satisfies Record<string, EngineConnection>;

/**
 * Renders the banner of a state.
 *
 * @param connection - State of the engine.
 * @returns The retry spy.
 */
function renderBanner(connection: EngineConnection) {
  const onRetry = vi.fn();
  render(
    <LanguageProvider>
      <ConnectionBanner connection={connection} onRetry={onRetry} />
    </LanguageProvider>,
  );
  return onRetry;
}

/** Asserts that no infinite or undefined number reached the screen. */
function expectNoInvalidNumber(): void {
  expect(document.body.textContent).not.toMatch(/∞|NaN|Infinity|undefined/);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each([
  ['fr', STRINGS_FR],
  ['en', STRINGS_EN],
] as const)('outage banner (%s)', (language, strings) => {
  const texts = strings.room.connection;

  beforeEach(() => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  });

  it('daily quota: resume time in the visitor’s zone with 00:00 UTC, no countdown, "try again now"', () => {
    const onRetry = renderBanner(STATES.quota);
    const resume = quotaResumeText(RESET, language, texts);
    expect(resume).toContain('00:00 UTC');

    expect(screen.getByText(texts.quota.title)).toBeInTheDocument();
    expect(document.body.textContent).toContain(texts.quota.text(resume));
    expect(document.body.textContent).not.toContain(texts.retryIn('1', '1').split(' ')[0] ?? '');
    fireEvent.click(screen.getByRole('button', { name: texts.retryNow }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expectNoInvalidNumber();
  });

  it('relay unreachable: countdown and attempt number, "try again", never the quota', () => {
    const onRetry = renderBanner(STATES.retrying);

    expect(screen.getByText(texts.reconnectingTitle)).toBeInTheDocument();
    expect(document.body.textContent).toContain(texts.unreachable);
    expect(document.body.textContent).toContain(texts.retryIn('4', '2'));
    expect(document.body.textContent).not.toContain(texts.quota.title);
    expect(document.body.textContent).not.toMatch(/quota|00:00 UTC/i);
    fireEvent.click(screen.getByRole('button', { name: texts.retry }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expectNoInvalidNumber();
  });

  it('attempts stopped: said in words with "try again", never an infinite delay', () => {
    renderBanner(STATES.paused);

    expect(document.body.textContent).toContain(texts.paused);
    expect(document.body.textContent).toContain(texts.unreachable);
    expect(screen.getByRole('button', { name: texts.retry })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/quota/i);
    expectNoInvalidNumber();
  });

  it('cause unknown: the usual cause and countdown; paused, like the case above', () => {
    renderBanner(STATES.unknown);
    expect(document.body.textContent).toContain(texts.causes['connection-lost']);
    expect(document.body.textContent).toContain(texts.retryIn('2', '1'));
    expect(document.body.textContent).not.toContain(texts.unreachable);
    expectNoInvalidNumber();
  });

  it('cause unknown and paused: the cause, the pause, "try again"', () => {
    renderBanner(STATES.unknownPaused);
    expect(document.body.textContent).toContain(texts.causes['connection-lost']);
    expect(document.body.textContent).toContain(texts.paused);
    expect(screen.getByRole('button', { name: texts.retry })).toBeInTheDocument();
    expectNoInvalidNumber();
  });

  it('a delay that is not a finite number reads as a pause', () => {
    renderBanner(STATES.noDelay);
    expect(document.body.textContent).toContain(texts.paused);
    expectNoInvalidNumber();
  });

  it('suspends sending during the quota pause, with the resume time under the field', () => {
    const resume = quotaResumeText(RESET, language, texts);
    render(
      <LanguageProvider>
        <Composer
          peer="Bob"
          onSend={() => Promise.resolve('id')}
          draft={EMPTY_DRAFT}
          onDraftChange={() => undefined}
          suspendedUntil={resume}
        />
      </LanguageProvider>,
    );
    const field = screen.getByRole('textbox');
    expect(field).toBeDisabled();
    expect(field).toHaveAttribute('placeholder', strings.room.composer.suspended);
    expect(document.body.textContent).toContain(strings.room.composer.suspendedHint(resume));
    expect(screen.getByRole('button', { name: strings.room.composer.send })).toBeDisabled();
  });
});

describe('outage on the room entry screen', () => {
  it.each([
    ['quota', STATES.quota, STRINGS_FR.room.connection.quota.title],
    ['retrying', STATES.retrying, STRINGS_FR.room.connection.unreachable],
    ['paused', STATES.paused, STRINGS_FR.room.connection.paused],
  ] as const)('shows the %s state under the form, with its button', (_name, state, text) => {
    const { factory, engines } = fakeEngineFactory();
    render(
      <LanguageProvider>
        <RoomScreen
          roomId={ROOM_ID}
          roomCreated={false}
          engineFactory={factory}
          tabStorage={{
            getItem: () => null,
            setItem: () => undefined,
            removeItem: () => undefined,
          }}
        />
      </LanguageProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Entrer comme Bob' }));
    const engine = engines.at(-1);
    engine?.connect(state);

    expect(document.body.textContent).toContain(text);
    expect(document.body.textContent).toContain(STRINGS_FR.join.progress.waiting);
    fireEvent.click(
      screen.getByRole('button', {
        name: state === STATES.quota ? 'Réessayer maintenant' : 'Réessayer',
      }),
    );
    expect(engine?.reconnectRequests).toBe(1);
    expectNoInvalidNumber();
  });
});
