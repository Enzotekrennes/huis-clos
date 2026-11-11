/**
 * Key-theft interface with states built by hand, in French and in English:
 * the menu item disabled with its reason without a session, the thread
 * marked from the store's verdicts (tags, recovered text, reasons, the
 * separator at the theft, the two healing moments in the right places), the
 * banner with its counters and stop button, the attacker's trace in teaching
 * mode, and a label in both languages for every reason the store can give.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConversationMessage } from '../../features/conversation/index.ts';
import { LANGUAGE_STORAGE_KEY, LanguageProvider } from '../../features/i18n/index.ts';
import {
  KeyTheftBanner,
  type KeyTheftMessage,
  type KeyTheftNotEvaluatedReason,
  type KeyTheftState,
  type KeyTheftUnreadableReason,
  type KeyTheftVerdict,
} from '../../features/key-theft/index.ts';
import { TAB_IDENTITY_STORAGE_KEY } from '../../features/keystore/index.ts';
import { STRINGS_EN } from '../strings.en.ts';
import { STRINGS_FR } from '../strings.fr.ts';
import { MessageThread } from './MessageThread.tsx';
import { RoomScreen } from './RoomScreen.tsx';
import {
  conversationOf,
  fakeEngineFactory,
  installDialogStandIn,
  message,
  participant,
} from './test-support.ts';

/** A valid room identifier. */
const ROOM_ID = 'IeICPRuCyUkmLY-SatAD_Q';

/** Instant of the theft. */
const STOLEN_AT = Date.UTC(2026, 10, 11, 13, 4);

/** Every reason the store can give for an unreadable message. */
const UNREADABLE: readonly KeyTheftUnreadableReason[] = [
  'MESSAGE_KEY_ERASED',
  'CHAIN_CLOSED_BEFORE_THEFT',
  'RATCHET_KEY_AFTER_THEFT',
  'AUTHENTICATION_FAILED',
  'TOO_MANY_SKIPPED_MESSAGES',
  'INVALID_HEADER',
];

/** Every reason the store can give for an entry without a verdict. */
const NOT_EVALUATED: readonly KeyTheftNotEvaluatedReason[] = [
  'NO_PAYLOAD',
  'INVALID_PAYLOAD',
  'INVALID_PLAINTEXT',
];

/**
 * One message of the conversation and its entry in the store.
 *
 * @param id - Identifier.
 * @param direction - Who wrote it.
 * @param period - Before or after the theft.
 * @param verdict - What the store says.
 * @returns The message and its entry.
 */
function pair(
  id: string,
  direction: 'sent' | 'received',
  period: KeyTheftMessage['period'],
  verdict: KeyTheftVerdict,
): { message: ConversationMessage; entry: KeyTheftMessage } {
  return {
    message: message({
      id,
      direction,
      status: direction === 'sent' ? 'sent' : 'received',
      text: `texte ${id}`,
      timestamp: STOLEN_AT + (period === 'after-theft' ? 60_000 : -60_000),
    }),
    entry: {
      id,
      direction,
      period,
      verdict,
      trace:
        verdict.status === 'not-evaluated'
          ? null
          : {
              direction: direction === 'sent' ? 'from-victim' : 'to-victim',
              steps: [
                verdict.status === 'readable'
                  ? { step: 'attacker-outcome', read: true }
                  : { step: 'attacker-outcome', read: false, reason: verdict.reason },
              ],
            },
    },
  };
}

/** The conversation of the test, in order. */
const PAIRS = [
  pair('b1', 'received', 'before-theft', { status: 'unreadable', reason: 'MESSAGE_KEY_ERASED' }),
  pair('a1', 'sent', 'before-theft', { status: 'unreadable', reason: 'CHAIN_CLOSED_BEFORE_THEFT' }),
  pair('a2', 'sent', 'after-theft', { status: 'readable', text: 'on change de lieu', sentAt: 0 }),
  pair('a3', 'sent', 'after-theft', { status: 'unreadable', reason: 'RATCHET_KEY_AFTER_THEFT' }),
  pair('b2', 'received', 'after-theft', {
    status: 'readable',
    text: 'écrit entre-temps',
    sentAt: 0,
  }),
  pair('b3', 'received', 'after-theft', {
    status: 'unreadable',
    reason: 'RATCHET_KEY_AFTER_THEFT',
  }),
  pair('x1', 'received', 'after-theft', { status: 'not-evaluated', reason: 'NO_PAYLOAD' }),
];

/** The store's state for that conversation. */
const STOLEN: Extract<KeyTheftState, { status: 'stolen' }> = {
  status: 'stolen',
  peer: 'Bob',
  stolenAt: STOLEN_AT,
  stolenSessionState: '{}',
  messages: PAIRS.map((item) => item.entry),
  counts: {
    total: 7,
    readable: 2,
    unreadable: 4,
    notEvaluated: 1,
    beforeTheft: { readable: 0, unreadable: 2, notEvaluated: 0 },
    afterTheft: { readable: 2, unreadable: 2, notEvaluated: 1 },
  },
  recovery: { victimMessageId: 'a3', peerMessageId: 'b3' },
};

/**
 * Renders the thread of the conversation with Bob during the simulation.
 *
 * @param pedagogy - Whether the teaching mode is on.
 */
function renderThread(pedagogy = false): void {
  render(
    <LanguageProvider>
      <MessageThread
        roomId={ROOM_ID}
        peer={{ pseudo: 'Bob', online: true }}
        messages={PAIRS.map((item) => item.message)}
        self="Alice"
        pedagogy={pedagogy}
        openTraces={new Set()}
        theft={STOLEN}
      />
    </LanguageProvider>,
  );
}

/**
 * The thread entry that shows a text.
 *
 * @param text - Text of the bubble.
 * @returns The `.message` element.
 */
function entryOf(text: string): HTMLElement {
  const bubble = screen.getByText(text, { selector: '.message__bubble' });
  const entry = bubble.closest<HTMLElement>('.message');
  if (entry === null) {
    throw new Error(`No thread entry shows "${text}".`);
  }
  return entry;
}

/**
 * Pseudo-text of the thread in DOM order, one token per mark or message.
 *
 * @returns The tokens.
 */
function threadOrder(): string[] {
  return [...document.querySelectorAll('.theft-separator, .theft-recovery, .message__bubble')].map(
    (element) =>
      element.classList.contains('theft-separator')
        ? 'THEFT'
        : element.classList.contains('theft-recovery--victim')
          ? 'VICTIM'
          : element.classList.contains('theft-recovery--peer')
            ? 'PEER'
            : element.textContent,
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  installDialogStandIn();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('menu item', () => {
  /**
   * Renders Alice's tab, online with Bob.
   *
   * @param hasSession - Whether a session with Bob exists.
   */
  function renderTab(hasSession: boolean): void {
    const { factory, engines } = fakeEngineFactory();
    const stored = JSON.stringify({ roomId: ROOM_ID, pseudo: 'Alice' });
    render(
      <LanguageProvider>
        <RoomScreen
          roomId={ROOM_ID}
          roomCreated={false}
          engineFactory={factory}
          tabStorage={{
            getItem: (key) => (key === TAB_IDENTITY_STORAGE_KEY ? stored : null),
            setItem: () => undefined,
            removeItem: () => undefined,
          }}
        />
      </LanguageProvider>,
    );
    engines.at(-1)?.publish({
      connection: { status: 'online' },
      participants: [participant('Alice', true, true), participant('Bob', true)],
      conversations: {
        Bob: {
          ...conversationOf('Bob', []),
          hasSession,
          verification: hasSession ? 'unverified' : null,
        },
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Plus d’options' }));
  }

  it('is disabled without a session, with its reason shown and tied to it', () => {
    renderTab(false);
    const item = screen.getByRole('button', { name: 'Simuler un vol de clé' });
    expect(item).toBeDisabled();
    expect(item).toHaveAccessibleDescription(/Aucune session ouverte avec Bob/);
  });

  it('opens the confirmation with a session, which says what is copied and that nothing leaves', () => {
    renderTab(true);
    const item = screen.getByRole('button', { name: 'Simuler un vol de clé' });
    expect(item).toBeEnabled();
    fireEvent.click(item);
    expect(document.body.textContent).toContain('clés de chaîne, clé privée de cliquet');
    expect(document.body.textContent).toContain('Rien n’est envoyé ni enregistré');
    // The copy is the session state only: the dialog says what a real theft of the device
    // would add, and does not claim the simulation is that theft.
    expect(document.body.textContent).toContain(
      'Le vol réel de l’appareil livrerait en plus vos clés d’identité et l’historique en clair',
    );
    expect(document.body.textContent).not.toContain('qui volerait votre appareil');
  });
});

describe('thread during a simulation', () => {
  it('marks every message from the store’s verdict, by icon, words and pattern', () => {
    renderThread();

    const readable = entryOf('texte a2');
    expect(readable).toHaveClass('message--theft-readable');
    expect(within(readable).getByText('Lisible par l’attaquant')).toBeInTheDocument();
    expect(readable.querySelector('.theft-note')).toHaveTextContent(
      'Texte retrouvé par l’attaquant « on change de lieu »',
    );

    const before = entryOf('texte a1');
    expect(before).toHaveClass('message--theft-unreadable');
    expect(within(before).getByText('Illisible : antérieur au vol')).toBeInTheDocument();
    expect(before.querySelector('.theft-note')).toHaveTextContent(
      'Toute sa chaîne de clés avait été close et effacée avant le vol.',
    );

    const notEvaluated = entryOf('texte x1');
    expect(notEvaluated).toHaveClass('message--theft-not-evaluated');
    expect(within(notEvaluated).getByText('Non évalué')).toBeInTheDocument();
    // Each status has its own icon shape.
    expect(readable.querySelector('.theft-tag svg')?.innerHTML).not.toBe(
      before.querySelector('.theft-tag svg')?.innerHTML,
    );
  });

  it('puts the separator at the theft and the two healing moments before the messages the store names', () => {
    renderThread();
    expect(threadOrder()).toEqual([
      'texte b1',
      'texte a1',
      'THEFT',
      'texte a2',
      'VICTIM',
      'texte a3',
      'texte b2',
      'PEER',
      'texte b3',
      'texte x1',
    ]);
    // The message of the correspondent written in between stays readable.
    expect(entryOf('texte b2')).toHaveClass('message--theft-readable');
    expect(document.body.textContent).toContain(
      'Ceux que Bob écrit avant d’avoir reçu ce message restent lisibles.',
    );
  });

  it('shows the attacker’s attempt under each tried message in teaching mode only', () => {
    renderThread(false);
    expect(screen.queryByText('Comment l’attaquant a tenté de lire ce message')).toBeNull();
  });

  it('shows the attempt in teaching mode, except for an entry without a trace', () => {
    renderThread(true);
    expect(screen.getAllByText('Comment l’attaquant a tenté de lire ce message')).toHaveLength(6);
    expect(within(entryOf('texte x1')).queryByText(/Comment l’attaquant/)).toBeNull();
  });
});

describe('banner', () => {
  it('tells what the attacker holds and since when, counts both periods, and stops', () => {
    const onStop = vi.fn();
    render(
      <LanguageProvider>
        <KeyTheftBanner
          peer="Bob"
          time="14:04"
          counts={STOLEN.counts}
          otherConversationShown={false}
          onStop={onStop}
          formatNumber={String}
          strings={STRINGS_FR.keyTheft}
        />
      </LanguageProvider>,
    );
    const region = screen.getByRole('region', { name: 'Vol de clé simulé à 14:04' });
    expect(region).toHaveTextContent('clé privée de cliquet');
    const rows = within(region).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('Avant le vol020');
    expect(rows[2]).toHaveTextContent('Après le vol221');
    fireEvent.click(within(region).getByRole('button', { name: 'Terminer la simulation du vol' }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });
});

describe.each([
  ['fr', STRINGS_FR],
  ['en', STRINGS_EN],
] as const)('labels (%s)', (language, strings) => {
  it('has a short label and a sentence for every reason of the store', () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
    for (const reason of UNREADABLE) {
      expect(strings.keyTheft.unreadable[reason].short.length).toBeGreaterThan(0);
      expect(strings.keyTheft.unreadable[reason].sentence.length).toBeGreaterThan(10);
    }
    for (const reason of NOT_EVALUATED) {
      expect(strings.keyTheft.notEvaluated[reason].length).toBeGreaterThan(10);
    }
  });

  it('renders the thread marks in this language', () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
    renderThread();
    expect(
      within(entryOf('texte a2')).getByText(strings.keyTheft.tags.readable),
    ).toBeInTheDocument();
    expect(document.body.textContent).toContain(strings.keyTheft.recovery.victimTitle);
    expect(document.body.textContent).toContain(strings.keyTheft.recovery.peerTitle('Bob'));
  });
});
