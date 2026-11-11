/**
 * Component tests of the teaching mode in the room screen. The conversations
 * shown are produced by real engines (real X3DH and Double Ratchet, from the
 * engine's test fixtures) and handed to the screen through a fake engine, so
 * every value on screen comes from a real trace.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ConversationEngineState } from '../../features/conversation/index.ts';
import {
  conversation,
  createRoom,
  openAliceAndBob,
  settle,
  stopBuiltEngines,
} from '../../features/conversation/testing/harness.ts';
import { LANGUAGE_STORAGE_KEY, LanguageProvider } from '../../features/i18n/index.ts';
import { TAB_IDENTITY_STORAGE_KEY } from '../../features/keystore/index.ts';
import { PEDAGOGY_STORAGE_KEY } from '../../features/pedagogy/index.ts';
import { RoomScreen } from './RoomScreen.tsx';
import { fakeEngineFactory, message, participant, type FakeEngine } from './test-support.ts';

/** Room of the fake engine (the screen does not check it against the real one). */
const ROOM_ID = 'IeICPRuCyUkmLY-SatAD_Q';

afterEach(stopBuiltEngines);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

/**
 * Plays a short real conversation: Alice opens the session, Bob answers
 * (a ratchet turn), Alice answers back.
 *
 * @returns Alice's conversation with Bob, as her engine publishes it.
 */
async function realConversation(): Promise<ConversationEngineState['conversations']> {
  const room = createRoom();
  const { alice, bob } = await openAliceAndBob(room);
  await alice.engine.sendMessage('Bob', 'Salut Bob');
  await settle(alice, bob);
  await bob.engine.sendMessage('Alice', 'Salut Alice');
  await settle(alice, bob);
  await alice.engine.sendMessage('Bob', 'Ça marche');
  await settle(alice, bob);
  return { Bob: conversation(alice, 'Bob') };
}

/**
 * Renders Alice's room with a fake engine showing a given conversation.
 *
 * @param conversations - Conversations of Alice's engine.
 * @returns Alice's fake engine.
 */
function renderAlice(conversations: ConversationEngineState['conversations']): FakeEngine {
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
  const engine = engines.at(-1);
  if (engine === undefined) {
    throw new Error('No engine was built.');
  }
  engine.publish({
    connection: { status: 'online' },
    participants: [participant('Alice', true, true), participant('Bob', true)],
    conversations,
  });
  return engine;
}

/**
 * Switches the teaching mode on.
 */
function switchOn(): void {
  fireEvent.click(screen.getByRole('switch', { name: 'Pédagogie' }));
}

describe('teaching mode', () => {
  it('stays hidden until switched on, then is remembered for the tab', async () => {
    renderAlice(await realConversation());

    expect(screen.getByText(/Session ouverte avec Bob · X3DH/)).toBeInTheDocument();
    expect(screen.queryByText('Comment la session a été ouverte')).not.toBeInTheDocument();
    expect(screen.queryByText('Comment ce message a été chiffré')).not.toBeInTheDocument();

    switchOn();

    expect(screen.getByRole('switch', { name: 'Pédagogie' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(sessionStorage.getItem(PEDAGOGY_STORAGE_KEY)).toBe('on');
  });

  it('details the session opening with its exchanges and the shared key', async () => {
    renderAlice(await realConversation());
    switchOn();

    expect(screen.getByText(/combiné 4 échanges Diffie-Hellman/)).toBeInTheDocument();
    expect(screen.getByText(/Signature de la pré-clé de Bob vérifiée/)).toBeInTheDocument();
    for (const step of ['DH1', 'DH2', 'DH3', 'DH4', 'SK']) {
      expect(screen.getByText(step)).toBeInTheDocument();
    }
    expect(screen.getByText('identité Alice × pré-clé signée Bob')).toBeInTheDocument();
    expect(screen.getAllByText(/Secret partagé SK/).length).toBeGreaterThan(0);
    // Said once, in the session opening: the secrets shown are a copy kept by the demo, not
    // something the session state still holds.
    expect(
      screen.getAllByText(/la démo garde dans la mémoire de cet onglet une copie des secrets/),
    ).toHaveLength(1);
  });

  it('opens the latest trace with key, header and ciphertext, each with its location', async () => {
    renderAlice(await realConversation());
    switchOn();

    const traces = screen.getAllByRole('group');
    const last = traces.at(-1);
    if (last === undefined) {
      throw new Error('No trace disclosure.');
    }
    expect(last).toHaveAttribute('open');
    const body = within(last);
    expect(body.getByText(/^Bob a écrit avec une nouvelle clé de cliquet/)).toBeInTheDocument();
    expect(body.getByText('Clé de chaîne d’envoi n°0')).toBeInTheDocument();
    expect(body.getByText('En-tête')).toBeInTheDocument();
    expect(body.getByText(/^Texte chiffré · XChaCha20-Poly1305 · \d+ octets$/)).toBeInTheDocument();
    expect(body.getAllByText('Secret · reste dans l’onglet')).toHaveLength(1);
    expect(body.getAllByText('Envoyé au relais')).toHaveLength(2);
    expect(screen.queryByText(/AES-GCM/)).not.toBeInTheDocument();
  });

  it('marks the turn of the Diffie-Hellman ratchet with its explanation', async () => {
    renderAlice(await realConversation());
    switchOn();

    expect(screen.getByText('Nouvelles clés Diffie-Hellman : tour de Bob')).toBeInTheDocument();
    expect(screen.getByText('Nouvelles clés Diffie-Hellman : tour d’Alice')).toBeInTheDocument();
    expect(screen.getAllByText(/Une nouvelle paire de clés a été tirée/)).toHaveLength(2);
  });

  it('gives the reason of a rejected envelope in its trace, without any text', async () => {
    const conversations = await realConversation();
    const bob = conversations.Bob;
    if (bob === undefined) {
      throw new Error('No conversation.');
    }
    const rejected = message({
      id: 'rejected',
      status: 'rejected',
      text: null,
      rejection: 'DUPLICATE_MESSAGE',
      timestamp: (bob.messages.at(-1)?.timestamp ?? 0) + 1,
    });
    renderAlice({ Bob: { ...bob, messages: [...bob.messages, rejected] } });
    switchOn();

    fireEvent.click(screen.getByText('Pourquoi ce message a été rejeté'));
    expect(
      screen.getByText(
        /Ce message a été rejeté : il avait déjà été reçu une fois : ce second exemplaire n’est pas déchiffré\. Aucun texte/,
      ),
    ).toBeInTheDocument();
  });

  it('says the secrets of a restored message were erased instead of empty boxes', async () => {
    const conversations = await realConversation();
    const bob = conversations.Bob;
    if (bob === undefined) {
      throw new Error('No conversation.');
    }
    const restored = bob.messages.map((entry) => ({
      ...entry,
      trace: {
        ...entry.trace,
        secretsErased: true,
        ratchet:
          entry.trace.ratchet === null
            ? null
            : {
                ...entry.trace.ratchet,
                secretsErased: true,
                steps: entry.trace.ratchet.steps.map((step) => ({
                  ...step,
                  values: step.values.map((value) =>
                    value.secret ? { ...value, hex: null } : value,
                  ),
                })),
              },
      },
    }));
    renderAlice({ Bob: { ...bob, messages: restored } });
    switchOn();

    expect(
      screen.getAllByText(/les secrets de ce message \(clés\) ont été effacés/).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText('Secret effacé au rechargement').length).toBeGreaterThan(0);
    // After a reload no copy is left in the tab, so the page no longer speaks of one.
    expect(screen.queryByText(/une copie des secrets/)).not.toBeInTheDocument();
  });

  it('is translated into English', async () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    renderAlice(await realConversation());
    fireEvent.click(screen.getByRole('switch', { name: 'Teaching mode' }));

    expect(screen.getByText('How the session was opened')).toBeInTheDocument();
    expect(screen.getAllByText('Sending chain key no. 0').length).toBeGreaterThan(0);
    expect(screen.getByText('New Diffie-Hellman keys: turn of Bob')).toBeInTheDocument();
    expect(screen.getAllByText('Sent to the relay').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/the demo keeps a copy of the secrets/)).toHaveLength(1);
  });
});

describe('capricious network', () => {
  it('appears with the teaching mode and drives the engine', async () => {
    const engine = renderAlice(await realConversation());
    expect(screen.queryByRole('heading', { name: 'Réseau capricieux' })).not.toBeInTheDocument();
    switchOn();

    fireEvent.click(screen.getByRole('switch', { name: 'Retenir mes envois' }));
    expect(engine.getState().capriciousNetwork.enabled).toBe(true);

    const bob = engine.getState().conversations.Bob;
    if (bob === undefined) {
      throw new Error('No conversation.');
    }
    const held = ['un', 'deux', 'trois'].map((text, index) =>
      message({
        id: `held-${String(index)}`,
        direction: 'sent',
        status: 'held',
        text,
        timestamp: (bob.messages.at(-1)?.timestamp ?? 0) + index + 1,
      }),
    );
    engine.publish({
      conversations: { Bob: { ...bob, messages: [...bob.messages, ...held] } },
      capriciousNetwork: {
        enabled: true,
        held: held.map((entry) => ({ messageId: entry.id, peer: 'Bob', payload: 'x' })),
      },
    });

    expect(screen.getByText('Retenu n°1 · pour Bob')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Relâcher.«.trois.»$/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Perdre.«.un.»$/ }));
    expect(engine.calls.release).toEqual(['held-2']);
    expect(engine.calls.drop).toEqual(['held-0']);
    expect(screen.getByRole('button', { name: /^Relâcher.«.deux.»$/ })).toBeInTheDocument();

    // Leaving the teaching mode stops retaining and releases what is left.
    fireEvent.click(screen.getByRole('switch', { name: 'Pédagogie' }));
    expect(engine.getState().capriciousNetwork).toEqual({ enabled: false, held: [] });
  });
});
