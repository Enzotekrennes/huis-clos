/**
 * Non-regression tests of the room screens against pseudos that are names of
 * `Object.prototype` properties (`constructor`, `toString`, `__proto__`), and
 * of the per-correspondent sending state (no second send after switching
 * back and forth, a failure still shown on return).
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConversationError } from '../../features/conversation/index.ts';
import { LanguageProvider } from '../../features/i18n/index.ts';
import { TAB_IDENTITY_STORAGE_KEY } from '../../features/keystore/index.ts';
import { RoomScreen } from './RoomScreen.tsx';
import {
  conversationOf,
  fakeEngineFactory,
  message,
  participant,
  type FakeEngine,
} from './test-support.ts';

/** A valid room identifier. */
const ROOM_ID = 'IeICPRuCyUkmLY-SatAD_Q';

/** Trace of a message decrypted during this run. */
const LIVE_TRACE = { payload: null, keyAgreement: null, ratchet: null, secretsErased: false };

/**
 * Renders Alice's room screen with a fake engine.
 *
 * @returns The engines built so far (live list) and the unmount function.
 */
function renderAlice() {
  const { factory, engines } = fakeEngineFactory();
  const stored = JSON.stringify({ roomId: ROOM_ID, pseudo: 'Alice' });
  const { unmount } = render(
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
  return { engines, unmount };
}

/**
 * The engine built last.
 *
 * @param engines - Engines built so far.
 * @returns The newest one.
 */
function latest(engines: FakeEngine[]): FakeEngine {
  const engine = engines.at(-1);
  if (engine === undefined) {
    throw new Error('No engine was built.');
  }
  return engine;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('pseudos named after Object.prototype properties', () => {
  it('lists them before their conversations are loaded', () => {
    const { engines } = renderAlice();
    latest(engines).publish({
      connection: { status: 'online' },
      participants: [
        participant('Alice', true, true),
        participant('constructor', true),
        participant('toString', false),
        participant('__proto__', true),
      ],
    });

    expect(screen.getByRole('option', { name: 'constructor, en ligne' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'toString, hors ligne' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '__proto__, en ligne' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Correspondant' })).toHaveValue('constructor');
    expect(screen.getByRole('textbox', { name: 'Message pour constructor' })).toHaveValue('');
  });

  it('keeps a draft for each of them and sends to the one shown', async () => {
    const { engines } = renderAlice();
    const engine = latest(engines);
    engine.publish({
      connection: { status: 'online' },
      participants: [
        participant('Alice', true, true),
        participant('constructor', true),
        participant('toString', true),
      ],
    });
    const picker = screen.getByRole('combobox', { name: 'Correspondant' });
    fireEvent.change(picker, { target: { value: 'toString' } });
    const field = screen.getByRole('textbox', { name: 'Message pour toString' });
    expect(field).toHaveValue('');
    fireEvent.change(field, { target: { value: 'Pour toString' } });
    fireEvent.change(picker, { target: { value: 'constructor' } });
    expect(screen.getByRole('textbox', { name: 'Message pour constructor' })).toHaveValue('');
    fireEvent.change(picker, { target: { value: 'toString' } });
    expect(screen.getByRole('textbox', { name: 'Message pour toString' })).toHaveValue(
      'Pour toString',
    );

    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message pour toString' }), {
      key: 'Enter',
    });
    await vi.waitFor(() => {
      expect(engine.sent).toEqual([{ peer: 'toString', text: 'Pour toString' }]);
    });
  });

  it('announces a message from __proto__ and shows it on demand', () => {
    const { engines } = renderAlice();
    const engine = latest(engines);
    engine.publish({
      connection: { status: 'online' },
      participants: [
        participant('Alice', true, true),
        participant('constructor', true),
        participant('__proto__', true),
      ],
    });

    engine.publish({
      // `fromEntries` creates an own `__proto__` key, as a decoded record would.
      conversations: Object.fromEntries([
        [
          '__proto__',
          conversationOf('__proto__', [
            message({ id: 'p', peer: '__proto__', text: 'Venu de __proto__', trace: LIVE_TRACE }),
          ]),
        ],
      ]),
    });

    expect(screen.getByRole('combobox', { name: 'Correspondant' })).toHaveValue('constructor');
    fireEvent.click(screen.getByRole('button', { name: 'Afficher la conversation' }));
    expect(screen.getByText('Venu de __proto__')).toBeInTheDocument();
  });

  it('reopens after a reload with a restored conversation with constructor', () => {
    const first = renderAlice();
    first.unmount();
    const { engines } = renderAlice();
    latest(engines).publish({
      connection: { status: 'online' },
      participants: [participant('Alice', true, true), participant('constructor', true)],
      conversations: Object.fromEntries([
        [
          'constructor',
          conversationOf('constructor', [
            message({ id: 'r', peer: 'constructor', text: 'Historique' }),
          ]),
        ],
      ]),
    });

    expect(screen.getByText('Historique')).toBeInTheDocument();
    expect(screen.getByText('constructor en ligne')).toBeInTheDocument();
  });
});

describe('sending state per correspondent', () => {
  /**
   * Puts Alice online with Bob and Carol, Bob shown first.
   *
   * @param engine - Alice's engine.
   */
  function roomOfThree(engine: FakeEngine): void {
    engine.publish({
      connection: { status: 'online' },
      participants: [
        participant('Alice', true, true),
        participant('Bob', true),
        participant('Carol', true),
      ],
    });
  }

  /**
   * Makes the next sends wait until the test settles them.
   *
   * @param engine - Alice's engine.
   * @returns Functions settling the oldest pending send.
   */
  function deferSends(engine: FakeEngine) {
    const pending: { resolve: (id: string) => void; reject: (error: unknown) => void }[] = [];
    engine.sendMessage = (peer: string, text: string) => {
      engine.sent.push({ peer, text });
      return new Promise<string>((resolve, reject) => {
        pending.push({ resolve, reject });
      });
    };
    return {
      resolve: () => {
        pending.shift()?.resolve('sent-1');
      },
      reject: (error: unknown) => {
        pending.shift()?.reject(error);
      },
    };
  }

  it('does not send twice after switching away and back while the first send waits', async () => {
    const { engines } = renderAlice();
    const engine = latest(engines);
    roomOfThree(engine);
    const sends = deferSends(engine);
    const picker = screen.getByRole('combobox', { name: 'Correspondant' });

    const field = screen.getByRole('textbox', { name: 'Message pour Bob' });
    fireEvent.change(field, { target: { value: 'Salut' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.change(picker, { target: { value: 'Carol' } });
    fireEvent.change(picker, { target: { value: 'Bob' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message pour Bob' }), { key: 'Enter' });

    expect(engine.sent).toEqual([{ peer: 'Bob', text: 'Salut' }]);
    await act(async () => {
      sends.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole('textbox', { name: 'Message pour Bob' })).toHaveValue('');
  });

  it('shows the failure of a send on return to its conversation', async () => {
    const { engines } = renderAlice();
    const engine = latest(engines);
    roomOfThree(engine);
    const sends = deferSends(engine);
    const picker = screen.getByRole('combobox', { name: 'Correspondant' });
    const field = screen.getByRole('textbox', { name: 'Message pour Bob' });
    fireEvent.change(field, { target: { value: 'Salut' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.change(picker, { target: { value: 'Carol' } });

    await act(async () => {
      sends.reject(new ConversationError('RELAY_OFFLINE', 'Relay unreachable.'));
      await Promise.resolve();
    });
    expect(screen.queryByText(/Relais injoignable/)).not.toBeInTheDocument();

    fireEvent.change(picker, { target: { value: 'Bob' } });
    expect(screen.getByText(/Relais injoignable/)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message pour Bob' })).toHaveValue('Salut');
  });
});
