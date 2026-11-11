/**
 * Component tests of the room flows on a fake engine: several correspondents
 * (picker, new-message notice), leaving the room (cancel, confirm, failure),
 * the engine lifecycle (unmount, StrictMode), exit screens, the English
 * interface and the error boundary.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConversationError } from '../../features/conversation/index.ts';
import { TAB_IDENTITY_STORAGE_KEY } from '../../features/keystore/index.ts';
import { LANGUAGE_STORAGE_KEY, LanguageProvider } from '../../features/i18n/index.ts';
import { RoomErrorBoundary } from './RoomErrorBoundary.tsx';
import { RoomScreen } from './RoomScreen.tsx';
import {
  conversationOf,
  fakeEngineFactory,
  installDialogStandIn,
  message,
  participant,
  type FakeEngine,
} from './test-support.ts';

/** A valid room identifier (22 base64url characters). */
const ROOM_ID = 'IeICPRuCyUkmLY-SatAD_Q';

/** Trace of a message decrypted during this run (not restored history). */
const LIVE_TRACE = { payload: null, keyAgreement: null, ratchet: null, secretsErased: false };

/**
 * Storage of a tab that already chose `Alice` in the room.
 *
 * @returns The storage.
 */
function aliceTab() {
  const values = new Map([
    [TAB_IDENTITY_STORAGE_KEY, JSON.stringify({ roomId: ROOM_ID, pseudo: 'Alice' })],
  ]);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

/**
 * Renders the room screen of Alice's tab with a fake engine.
 *
 * @param options - Rendering options.
 * @param options.strict - Whether to mount under `StrictMode`.
 * @returns The engines built so far (live list) and the unmount function.
 */
function renderAlice(options: { strict?: boolean } = {}) {
  const { factory, engines } = fakeEngineFactory();
  const tree = (
    <LanguageProvider>
      <RoomScreen
        roomId={ROOM_ID}
        roomCreated={false}
        engineFactory={factory}
        tabStorage={aliceTab()}
      />
    </LanguageProvider>
  );
  const { unmount } = render(options.strict === true ? <StrictMode>{tree}</StrictMode> : tree);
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

/**
 * Puts Alice online with Bob (offline, registered first, with history) and
 * Bob2 (online), the situation of a Bob who came back under another name.
 *
 * @param engine - Alice's engine.
 */
function bobCameBackAsBob2(engine: FakeEngine): void {
  engine.publish({
    connection: { status: 'online' },
    participants: [
      participant('Alice', true, true),
      participant('Bob', false),
      participant('Bob2', true),
    ],
    conversations: {
      Bob: conversationOf('Bob', [message({ id: 'old', text: 'Ancien message de Bob' })]),
    },
  });
}

beforeAll(() => {
  installDialogStandIn();
});

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, '', `/r/${ROOM_ID}`);
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('correspondent shown', () => {
  /**
   * Puts Alice online with Bob and Carol, both online, Bob holding the
   * latest live message so he is shown first.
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
      conversations: {
        Bob: conversationOf('Bob', [message({ id: 'b1', text: 'Salut Alice', trace: LIVE_TRACE })]),
      },
    });
  }

  /**
   * Delivers a live message from Carol.
   *
   * @param engine - Alice's engine.
   */
  function carolWrites(engine: FakeEngine): void {
    engine.publish({
      conversations: {
        ...engine.getState().conversations,
        Carol: conversationOf('Carol', [
          message({ id: 'c1', peer: 'Carol', text: 'Message de Carol', trace: LIVE_TRACE }),
        ]),
      },
    });
  }

  it('keeps the thread and the recipient while text is being typed, and announces the other message', async () => {
    const { engines } = renderAlice();
    const engine = latest(engines);
    roomOfThree(engine);
    const field = screen.getByRole('textbox', { name: 'Message pour Bob' });
    fireEvent.change(field, { target: { value: 'Réponse pour Bob' } });

    carolWrites(engine);

    expect(screen.getByRole('combobox', { name: 'Correspondant' })).toHaveValue('Bob');
    expect(screen.getByText('Nouveau message de Carol')).toBeInTheDocument();
    expect(screen.queryByText('Message de Carol')).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message pour Bob' }), { key: 'Enter' });
    await vi.waitFor(() => {
      expect(engine.sent).toEqual([{ peer: 'Bob', text: 'Réponse pour Bob' }]);
    });
  });

  it('stays on the correspondent after a message was sent, field empty', async () => {
    const { engines } = renderAlice();
    const engine = latest(engines);
    roomOfThree(engine);
    const field = screen.getByRole('textbox', { name: 'Message pour Bob' });
    fireEvent.change(field, { target: { value: 'Premier' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await vi.waitFor(() => {
      expect(field).toHaveValue('');
    });

    carolWrites(engine);

    expect(screen.getByRole('combobox', { name: 'Correspondant' })).toHaveValue('Bob');
    expect(screen.getByText('Nouveau message de Carol')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Message pour Bob' }), {
      target: { value: 'Second' },
    });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message pour Bob' }), { key: 'Enter' });
    await vi.waitFor(() => {
      expect(engine.sent).toEqual([
        { peer: 'Bob', text: 'Premier' },
        { peer: 'Bob', text: 'Second' },
      ]);
    });
  });

  it('before any interaction, does not leave the conversation shown for a third party', () => {
    const { engines } = renderAlice();
    const engine = latest(engines);
    roomOfThree(engine);

    carolWrites(engine);

    expect(screen.getByRole('combobox', { name: 'Correspondant' })).toHaveValue('Bob');
    expect(screen.queryByText('Message de Carol')).not.toBeInTheDocument();
    expect(screen.getByText('Nouveau message de Carol')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message pour Bob' })).toBeInTheDocument();
  });

  it('puts the focus in the field of the conversation shown from the notice', () => {
    const { engines } = renderAlice();
    const engine = latest(engines);
    roomOfThree(engine);
    carolWrites(engine);

    fireEvent.click(screen.getByRole('button', { name: 'Afficher la conversation' }));

    expect(screen.getByRole('textbox', { name: 'Message pour Carol' })).toHaveFocus();
    expect(screen.getByText('Message de Carol')).toBeInTheDocument();
  });

  it('applies the initial choice to the first display after a reload', () => {
    const { engines } = renderAlice();
    // History restored from the key store, before the relay lists anyone.
    latest(engines).publish({
      conversations: {
        Bob: conversationOf('Bob', [message({ id: 'old', text: 'Ancien', timestamp: 1000 })]),
        Carol: conversationOf('Carol', [
          message({ id: 'recent', peer: 'Carol', text: 'Récent', timestamp: 2000 }),
        ]),
      },
    });
    expect(screen.getByText('Récent')).toBeInTheDocument();

    latest(engines).publish({
      connection: { status: 'online' },
      participants: [
        participant('Alice', true, true),
        participant('Bob', true),
        participant('Carol', false),
      ],
    });
    expect(screen.getByRole('combobox', { name: 'Correspondant' })).toHaveValue('Carol');
  });

  it('keeps a draft per correspondent when the visitor switches', () => {
    const { engines } = renderAlice();
    const engine = latest(engines);
    roomOfThree(engine);
    fireEvent.change(screen.getByRole('textbox', { name: 'Message pour Bob' }), {
      target: { value: 'Brouillon pour Bob' },
    });

    fireEvent.change(screen.getByRole('combobox', { name: 'Correspondant' }), {
      target: { value: 'Carol' },
    });
    expect(screen.getByRole('textbox', { name: 'Message pour Carol' })).toHaveValue('');

    fireEvent.change(screen.getByRole('combobox', { name: 'Correspondant' }), {
      target: { value: 'Bob' },
    });
    expect(screen.getByRole('textbox', { name: 'Message pour Bob' })).toHaveValue(
      'Brouillon pour Bob',
    );
    expect(engine.sent).toEqual([]);
  });

  it('after writing to Bob, Bob2 coming back is announced and shown on demand', async () => {
    const { engines } = renderAlice();
    const engine = latest(engines);
    engine.publish({
      connection: { status: 'online' },
      participants: [participant('Alice', true, true), participant('Bob', true)],
    });
    const field = screen.getByRole('textbox', { name: 'Message pour Bob' });
    fireEvent.change(field, { target: { value: 'Tu es là ?' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await vi.waitFor(() => {
      expect(engine.sent).toHaveLength(1);
    });

    engine.publish({
      participants: [
        participant('Alice', true, true),
        participant('Bob', false),
        participant('Bob2', true),
      ],
      conversations: {
        Bob2: conversationOf('Bob2', [
          message({ id: 'n', peer: 'Bob2', text: 'C’est Bob2', trace: LIVE_TRACE }),
        ]),
      },
    });

    expect(screen.getByRole('combobox', { name: 'Correspondant' })).toHaveValue('Bob');
    fireEvent.click(screen.getByRole('button', { name: 'Afficher la conversation' }));
    expect(screen.getByText('C’est Bob2')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message pour Bob2' })).toBeInTheDocument();
  });
});

describe('several correspondents', () => {
  it('announces the message of a correspondent who joined after an offline one', () => {
    const { engines } = renderAlice();
    const engine = latest(engines);
    bobCameBackAsBob2(engine);
    engine.publish({
      conversations: {
        ...engine.getState().conversations,
        Bob2: conversationOf('Bob2', [
          message({ id: 'new', peer: 'Bob2', text: 'Coucou, c’est Bob2', trace: LIVE_TRACE }),
        ]),
      },
    });

    expect(screen.getByRole('combobox', { name: 'Correspondant' })).toHaveValue('Bob');
    fireEvent.click(screen.getByRole('button', { name: 'Afficher la conversation' }));
    expect(screen.getByRole('log', { name: 'Messages' })).toHaveTextContent('Coucou, c’est Bob2');
    expect(screen.getByRole('textbox', { name: 'Message pour Bob2' })).toHaveFocus();
  });

  it('switches the thread and the recipient with the picker, presence in each option', async () => {
    const { engines } = renderAlice();
    const engine = latest(engines);
    bobCameBackAsBob2(engine);
    const picker = screen.getByRole('combobox', { name: 'Correspondant' });

    expect(screen.getByRole('option', { name: 'Bob, hors ligne' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Bob2, en ligne' })).toBeInTheDocument();
    // Bob holds the only history: shown first.
    expect(picker).toHaveValue('Bob');
    expect(screen.getByText('Ancien message de Bob')).toBeInTheDocument();

    fireEvent.change(picker, { target: { value: 'Bob2' } });
    expect(screen.queryByText('Ancien message de Bob')).not.toBeInTheDocument();
    const field = screen.getByRole('textbox', { name: 'Message pour Bob2' });
    fireEvent.change(field, { target: { value: 'Salut Bob2' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await vi.waitFor(() => {
      expect(engine.sent).toEqual([{ peer: 'Bob2', text: 'Salut Bob2' }]);
    });
  });

  it('announces a message that arrived in a conversation not shown, and shows it on demand', () => {
    const { engines } = renderAlice();
    const engine = latest(engines);
    bobCameBackAsBob2(engine);
    fireEvent.change(screen.getByRole('combobox', { name: 'Correspondant' }), {
      target: { value: 'Bob' },
    });

    engine.publish({
      conversations: {
        ...engine.getState().conversations,
        Bob2: conversationOf('Bob2', [
          message({ id: 'new', peer: 'Bob2', text: 'Tu me vois ?', trace: LIVE_TRACE }),
        ]),
      },
    });

    // The visitor's choice holds; the message is announced, not hidden.
    expect(screen.getByRole('combobox', { name: 'Correspondant' })).toHaveValue('Bob');
    const notice = screen.getByText('Nouveau message de Bob2');
    expect(notice.closest('[role="status"]')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Afficher la conversation' }));
    expect(screen.getByText('Tu me vois ?')).toBeInTheDocument();
    expect(screen.queryByText('Nouveau message de Bob2')).not.toBeInTheDocument();
  });

  it('does not announce history restored from the key store', () => {
    const { engines } = renderAlice();
    const engine = latest(engines);
    bobCameBackAsBob2(engine);
    fireEvent.change(screen.getByRole('combobox', { name: 'Correspondant' }), {
      target: { value: 'Bob' },
    });
    engine.publish({
      conversations: {
        ...engine.getState().conversations,
        Bob2: conversationOf('Bob2', [message({ id: 'restored', peer: 'Bob2', text: 'Avant' })]),
      },
    });

    expect(screen.queryByText('Nouveau message de Bob2')).not.toBeInTheDocument();
  });
});

describe('leaving the room', () => {
  /**
   * Opens "More", then "Leave the room".
   */
  function openLeaveDialog(): void {
    fireEvent.click(screen.getByRole('button', { name: 'Plus d’options' }));
    fireEvent.click(screen.getByRole('button', { name: 'Quitter la salle' }));
  }

  it('cancel closes the dialog without leaving', () => {
    const { engines } = renderAlice();
    latest(engines).connect({ status: 'online' });
    openLeaveDialog();
    const dialog = screen.getByRole('dialog', { name: /^Quitter la salle/ });
    expect(dialog).toHaveAttribute('open');

    fireEvent.click(screen.getByRole('button', { name: 'Annuler' }));

    expect(dialog).not.toHaveAttribute('open');
    expect(latest(engines).calls.leave).toBe(0);
  });

  it('leave and erase calls leave once, then goes home', async () => {
    const { engines } = renderAlice();
    latest(engines).connect({ status: 'online' });
    openLeaveDialog();

    fireEvent.click(screen.getByRole('button', { name: 'Quitter et effacer' }));

    await vi.waitFor(() => {
      expect(window.location.pathname).toBe('/');
    });
    expect(latest(engines).calls.leave).toBe(1);
  });

  it('a refused erasure is explained, stays on the room, and cancel brings the tab back to life', async () => {
    const { engines } = renderAlice();
    const engine = latest(engines);
    engine.connect({ status: 'online' });
    engine.leave = () => {
      engine.calls.leave += 1;
      // The real engine closes itself before it tries to erase.
      engine.connect({ status: 'closed', reason: { kind: 'left' } });
      return Promise.reject(new Error('IndexedDB refused the deletion.'));
    };
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    openLeaveDialog();

    fireEvent.click(screen.getByRole('button', { name: 'Quitter et effacer' }));

    expect(await screen.findByText(/L’effacement a échoué/)).toBeInTheDocument();
    expect(window.location.pathname).toBe(`/r/${ROOM_ID}`);

    fireEvent.click(screen.getByRole('button', { name: 'Annuler' }));

    expect(engines).toHaveLength(2);
    expect(latest(engines).calls.start).toBe(1);
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument();
  });

  it('a room closed by this tab outside a leave gets an exit screen, not a dead conversation', () => {
    const { engines } = renderAlice();
    latest(engines).connect({ status: 'closed', reason: { kind: 'stopped' } });

    expect(
      screen.getByRole('heading', { level: 1, name: 'Salle fermée dans cet onglet' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reprendre dans cet onglet' }));
    expect(engines).toHaveLength(2);
  });
});

describe('engine lifecycle', () => {
  it('unmounting the screen stops the engine once and never leaves', () => {
    const { engines, unmount } = renderAlice();
    unmount();

    expect(engines).toHaveLength(1);
    expect(latest(engines).calls).toMatchObject({ start: 1, stop: 1, leave: 0 });
  });

  it('under StrictMode keeps one live engine and stops the first one', () => {
    const { engines } = renderAlice({ strict: true });

    expect(engines).toHaveLength(2);
    expect(engines[0]?.calls).toMatchObject({ start: 1, stop: 1, leave: 0 });
    expect(engines[1]?.calls).toMatchObject({ start: 1, stop: 0, leave: 0 });
    latest(engines).connect({ status: 'online' });
    expect(screen.getByText('Seul dans la salle')).toBeInTheDocument();
  });
});

describe('conversation states', () => {
  it('sends to an offline correspondent', async () => {
    const { engines } = renderAlice();
    const engine = latest(engines);
    engine.publish({
      connection: { status: 'online' },
      participants: [participant('Alice', true, true), participant('Bob', false)],
    });
    const field = screen.getByRole('textbox', { name: 'Message pour Bob' });
    expect(field).toBeEnabled();

    fireEvent.change(field, { target: { value: 'Tu liras ça plus tard' } });
    fireEvent.click(screen.getByRole('button', { name: 'Envoyer' }));

    await vi.waitFor(() => {
      expect(engine.sent).toEqual([{ peer: 'Bob', text: 'Tu liras ça plus tard' }]);
    });
  });

  it.each([
    [{ kind: 'failed' } as const, 'Impossible d’ouvrir vos clés dans cet onglet', 'Réessayer'],
    [
      { kind: 'rejected', code: 'INVALID_FRAME' } as const,
      'Le relais a refusé cet onglet',
      'Créer une nouvelle salle',
    ],
  ])('shows the exit screen %o', (reason, title, action) => {
    const { engines } = renderAlice();
    const closed =
      reason.kind === 'failed'
        ? {
            kind: 'failed' as const,
            error: new ConversationError('STORAGE_FAILED', 'IndexedDB refused to open.'),
          }
        : reason;
    latest(engines).connect({ status: 'closed', reason: closed });

    expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: action })).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent(/non audité/);
  });

  it('shows the room in English, warning strip included', () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    const { engines } = renderAlice();
    latest(engines).publish({
      connection: { status: 'online' },
      participants: [participant('Alice', true, true), participant('Bob', true)],
    });

    expect(
      screen.getByText(
        'Educational project, not audited: do not use it for sensitive conversations.',
        {
          normalizer: (text) => text,
        },
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('You are')).toBeInTheDocument();
    expect(screen.getByText('Bob online')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message to Bob' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Conversation with Bob' }),
    ).toBeInTheDocument();
  });
});

describe('error boundary', () => {
  it('catches a render failure under the room screen and leaves through the host', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { engines } = renderAlice();
    const engine = latest(engines);
    engine.publish({
      connection: { status: 'online' },
      participants: [participant('Alice', true, true), participant('Bob', true)],
    });
    // The thread formats times with a new formatter on each render.
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(() => {
      throw new RangeError('Simulated render failure');
    });

    engine.publish({
      conversations: { Bob: conversationOf('Bob', [message({ id: 'x', text: 'Boum' })]) },
    });

    expect(
      screen.getByRole('heading', { level: 1, name: 'Cet écran a rencontré une erreur' }),
    ).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Quitter la salle et effacer mes données' }),
      );
      await Promise.resolve();
    });
    expect(engine.calls.leave).toBe(1);
    expect(window.location.pathname).toBe('/');
  });

  /**
   * A child that always fails to render.
   *
   * @throws {Error} On every render.
   */
  function Broken(): never {
    throw new Error('Render failure');
  }

  it('replaces a screen that throws with a page offering home and leave', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const leave = vi.fn(() => Promise.resolve());
    render(
      <LanguageProvider>
        <RoomErrorBoundary resetKey="host" onLeave={leave}>
          <Broken />
        </RoomErrorBoundary>
      </LanguageProvider>,
    );

    expect(
      screen.getByRole('heading', { level: 1, name: 'Cet écran a rencontré une erreur' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Retour à l’accueil' })).toHaveAttribute('href', '/');

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Quitter la salle et effacer mes données' }),
      );
      await Promise.resolve();
    });
    expect(leave).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/');
  });

  it('offers only the way home when no engine runs', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    render(
      <LanguageProvider>
        <RoomErrorBoundary resetKey={null} onLeave={null}>
          <Broken />
        </RoomErrorBoundary>
      </LanguageProvider>,
    );

    expect(
      screen.getByRole('heading', { level: 1, name: 'This screen ran into an error' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Leave the room/ })).not.toBeInTheDocument();
  });

  it('keeps the room usable when a message timestamp is out of range', () => {
    const { engines } = renderAlice();
    latest(engines).publish({
      connection: { status: 'online' },
      participants: [participant('Alice', true, true), participant('Bob', true)],
      conversations: {
        Bob: conversationOf('Bob', [message({ id: 'x', text: 'Date hostile', timestamp: 8.7e15 })]),
      },
    });

    expect(screen.getByText('Date hostile')).toBeInTheDocument();
    expect(screen.getByText('heure inconnue')).toBeInTheDocument();
    expect(document.querySelector('time')).toBeNull();
  });
});
