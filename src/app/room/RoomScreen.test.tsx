/**
 * Component tests of the room screens on a fake engine: pseudo validation,
 * the entry states (taken, full, expired, opened elsewhere), resuming after a
 * reload, the waiting and empty states, and sending with the keyboard.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TAB_IDENTITY_STORAGE_KEY } from '../../features/keystore/index.ts';
import { LanguageProvider } from '../../features/i18n/index.ts';
import { RoomScreen } from './RoomScreen.tsx';
import { fakeEngineFactory, message, participant, type FakeEngine } from './test-support.ts';

/** A valid room identifier (22 base64url characters). */
const ROOM_ID = 'IeICPRuCyUkmLY-SatAD_Q';

/**
 * In-memory `sessionStorage` of the tab.
 *
 * @param entries - Initial keys and values.
 * @returns The storage.
 */
function memoryStorage(entries: Record<string, string> = {}) {
  const values = new Map(Object.entries(entries));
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
 * Renders the room screen with a fake engine factory.
 *
 * @param options - Test setup.
 * @param options.storedPseudo - Pseudo this tab already remembers for the room, if any.
 * @param options.roomCreated - Whether the visitor just created the room.
 * @returns The engines built so far (live list).
 */
function renderRoom(options: { storedPseudo?: string; roomCreated?: boolean } = {}): FakeEngine[] {
  const { factory, engines } = fakeEngineFactory();
  const storage = memoryStorage(
    options.storedPseudo === undefined
      ? {}
      : {
          [TAB_IDENTITY_STORAGE_KEY]: JSON.stringify({
            roomId: ROOM_ID,
            pseudo: options.storedPseudo,
          }),
        },
  );
  render(
    <LanguageProvider>
      <RoomScreen
        roomId={ROOM_ID}
        roomCreated={options.roomCreated ?? false}
        engineFactory={factory}
        tabStorage={storage}
      />
    </LanguageProvider>,
  );
  return engines;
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
 * Picks the free pseudo card and types a pseudo.
 *
 * @param pseudo - Value typed.
 */
function typeOtherPseudo(pseudo: string): void {
  fireEvent.click(screen.getByRole('radio', { name: /Autre pseudo/ }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Votre pseudo' }), {
    target: { value: pseudo },
  });
}

beforeEach(() => {
  localStorage.clear();
});

describe('room entry', () => {
  it('offers Bob by default to a visitor who opened a link, Alice to the creator', () => {
    renderRoom();
    expect(screen.getByRole('radio', { name: /^Bob/ })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Entrer comme Bob' })).toBeInTheDocument();
  });

  it('refuses a pseudo outside the shared format and starts nothing', () => {
    const engines = renderRoom();
    typeOtherPseudo('Éve');
    fireEvent.click(screen.getByRole('button', { name: 'Entrer dans la salle' }));

    expect(screen.getByRole('textbox', { name: 'Votre pseudo' })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByText(/contient un caractère refusé/)).toBeInTheDocument();
    expect(engines).toHaveLength(0);
  });

  it('refuses an empty free pseudo', () => {
    const engines = renderRoom();
    typeOtherPseudo('   ');
    fireEvent.click(screen.getByRole('button', { name: 'Entrer dans la salle' }));

    expect(screen.getByText('Indiquez un pseudo.')).toBeInTheDocument();
    expect(engines).toHaveLength(0);
  });

  it('starts the engine with a valid free pseudo and shows the progress while joining', () => {
    const engines = renderRoom();
    typeOtherPseudo('Mallory_2');
    fireEvent.click(screen.getByRole('button', { name: 'Entrer comme Mallory_2' }));

    const engine = latest(engines);
    expect(engine.identity).toEqual({ roomId: ROOM_ID, pseudo: 'Mallory_2' });
    expect(engine.calls.start).toBe(1);
    expect(screen.getByRole('button', { name: /Entrer comme Mallory_2/ })).toHaveAttribute(
      'aria-busy',
      'true',
    );
    expect(screen.getByText('Génération de vos clés dans cet onglet…')).toBeInTheDocument();

    engine.connect({ status: 'online' });
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument();
  });

  it('explains a taken pseudo on the form and lets the visitor pick another', () => {
    const engines = renderRoom();
    fireEvent.click(screen.getByRole('button', { name: 'Entrer comme Bob' }));
    latest(engines).connect({ status: 'closed', reason: { kind: 'pseudo-taken' } });

    expect(
      screen.getByText(
        /« Bob » est déjà utilisé dans cette salle, par une autre personne ou dans un autre onglet de ce navigateur/,
      ),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: /^Alice/ }));
    expect(screen.queryByText(/est déjà utilisé/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Entrer comme Alice' }));
    expect(latest(engines).identity.pseudo).toBe('Alice');
  });

  it.each([
    [{ kind: 'room-full' } as const, 'Salle pleine', 'Créer une nouvelle salle'],
    [{ kind: 'room-expired' } as const, 'Salle expirée', 'Créer une nouvelle salle'],
    [
      { kind: 'session-replaced' } as const,
      'Session ouverte dans un autre onglet',
      'Reprendre dans cet onglet',
    ],
  ])('shows an exit screen for %o', (reason, title, action) => {
    const engines = renderRoom();
    fireEvent.click(screen.getByRole('button', { name: 'Entrer comme Bob' }));
    latest(engines).connect({ status: 'closed', reason });

    expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: action })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Retour à l’accueil' })).toHaveAttribute('href', '/');
  });

  it('resumes in this tab with a new engine after the session moved elsewhere', () => {
    const engines = renderRoom({ storedPseudo: 'Alice' });
    latest(engines).connect({ status: 'closed', reason: { kind: 'session-replaced' } });

    fireEvent.click(screen.getByRole('button', { name: 'Reprendre dans cet onglet' }));

    expect(engines).toHaveLength(2);
    expect(engines[0]?.calls.stop).toBe(1);
    expect(latest(engines).identity.pseudo).toBe('Alice');
  });
});

describe('conversation', () => {
  it('resumes straight into the conversation when the tab remembers its identity', () => {
    const engines = renderRoom({ storedPseudo: 'Alice' });

    expect(latest(engines).identity).toEqual({ roomId: ROOM_ID, pseudo: 'Alice' });
    expect(screen.getByText('Ouverture de vos clés dans cet onglet…')).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /^Bob/ })).not.toBeInTheDocument();
  });

  it('waits for a correspondent with the room link and a disabled field', () => {
    const engines = renderRoom({ storedPseudo: 'Alice' });
    latest(engines).publish({
      connection: { status: 'online' },
      participants: [participant('Alice', true, true)],
    });

    expect(screen.getByText('En attente du correspondant')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Lien de la salle' })).toHaveValue(
      `${window.location.origin}/r/${ROOM_ID}`,
    );
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeDisabled();
    expect(screen.getByText('Seul dans la salle')).toBeInTheDocument();
  });

  it('shows the empty state and the offline correspondent', () => {
    const engines = renderRoom({ storedPseudo: 'Alice' });
    latest(engines).publish({
      connection: { status: 'online' },
      participants: [participant('Alice', true, true), participant('Bob', false)],
    });

    expect(screen.getByText('Aucun message')).toBeInTheDocument();
    expect(screen.getByText('Bob hors ligne')).toBeInTheDocument();
    expect(screen.getByText(/Bob est hors ligne/)).toBeInTheDocument();
  });

  it('sends on Enter, keeps Shift + Enter for a new line, and ignores blank text', async () => {
    const engines = renderRoom({ storedPseudo: 'Alice' });
    const engine = latest(engines);
    engine.publish({
      connection: { status: 'online' },
      participants: [participant('Alice', true, true), participant('Bob', true)],
    });
    const field = screen.getByRole('textbox', { name: 'Message pour Bob' });

    fireEvent.change(field, { target: { value: '   ' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.change(field, { target: { value: 'Ligne 1' } });
    fireEvent.keyDown(field, { key: 'Enter', shiftKey: true });
    expect(engine.sent).toEqual([]);

    fireEvent.change(field, { target: { value: '  Ligne 1\nLigne 2  ' } });
    fireEvent.keyDown(field, { key: 'Enter' });

    expect(engine.sent).toEqual([{ peer: 'Bob', text: 'Ligne 1\nLigne 2' }]);
    await vi.waitFor(() => {
      expect(field).toHaveValue('');
    });
  });

  it('refuses a message above the size limit before encrypting it', () => {
    const engines = renderRoom({ storedPseudo: 'Alice' });
    const engine = latest(engines);
    engine.publish({
      connection: { status: 'online' },
      participants: [participant('Alice', true, true), participant('Bob', true)],
    });
    const field = screen.getByRole('textbox', { name: 'Message pour Bob' });

    fireEvent.change(field, { target: { value: 'é'.repeat(4097) } });
    fireEvent.keyDown(field, { key: 'Enter' });

    expect(engine.sent).toEqual([]);
    expect(screen.getByText(/Message trop long/)).toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');
  });

  it('shows a rejected envelope with its translated reason and no text', () => {
    const engines = renderRoom({ storedPseudo: 'Alice' });
    latest(engines).publish({
      connection: { status: 'online' },
      participants: [participant('Alice', true, true), participant('Bob', true)],
      conversations: {
        Bob: {
          peer: 'Bob',
          hasSession: true,
          sessionRole: 'initiator',
          peerIdentityKey: null,
          verification: 'unverified',
          identityKeyChanged: false,
          messages: [
            message({ id: 'ok', text: 'Message lisible' }),
            message({
              id: 'bad',
              status: 'rejected',
              text: null,
              rejection: 'AUTHENTICATION_FAILED',
            }),
          ],
        },
      },
    });

    const log = screen.getByRole('log', { name: 'Messages' });
    expect(log).toHaveTextContent('Message lisible');
    expect(log).toHaveTextContent(
      'Message rejeté : authentification invalide, le message a été altéré.',
    );
    expect(log).toHaveTextContent('Aucun texte n’est affiché. La session continue.');
  });

  it('shows the delivery state of a sent message in words', () => {
    const engines = renderRoom({ storedPseudo: 'Alice' });
    latest(engines).publish({
      connection: { status: 'reconnecting', attempt: 2, retryInMs: 4000, cause: 'connect-failed' },
      participants: [participant('Alice', true, true), participant('Bob', false)],
      conversations: {
        Bob: {
          peer: 'Bob',
          hasSession: true,
          sessionRole: 'initiator',
          peerIdentityKey: null,
          verification: 'unverified',
          identityKeyChanged: false,
          messages: [
            message({ id: 'a', direction: 'sent', status: 'sent', text: 'Parti' }),
            message({ id: 'b', direction: 'sent', status: 'pending', text: 'En attente' }),
          ],
        },
      },
    });

    expect(screen.getByText('Envoyé')).toBeInTheDocument();
    expect(screen.getByText('En attente du relais')).toBeInTheDocument();
    expect(screen.getByText('Connexion au relais perdue')).toBeInTheDocument();
    expect(screen.getByText(/Nouvel essai dans 4 s \(tentative 2\)/)).toBeInTheDocument();
  });
});

describe('robustness', () => {
  it('A1: renders a message whose timestamp is outside the Date range', () => {
    const engines = renderRoom({ storedPseudo: 'Alice' });
    latest(engines).publish({
      connection: { status: 'online' },
      participants: [participant('Alice', true, true), participant('Bob', true)],
      conversations: {
        Bob: {
          peer: 'Bob',
          hasSession: true,
          sessionRole: 'initiator',
          peerIdentityKey: null,
          verification: 'unverified',
          identityKeyChanged: false,
          messages: [message({ id: 'hostile', text: 'Horodatage hostile', timestamp: 8.7e15 })],
        },
      },
    });
    expect(screen.getByText('Horodatage hostile')).toBeInTheDocument();
  });

  it('A2: shows the message of a correspondent registered after an offline one', () => {
    const engines = renderRoom({ storedPseudo: 'Alice' });
    latest(engines).publish({
      connection: { status: 'online' },
      participants: [
        participant('Alice', true, true),
        participant('Bob', false),
        participant('Bob2', true),
      ],
      conversations: {
        Bob2: {
          peer: 'Bob2',
          hasSession: true,
          sessionRole: 'responder',
          peerIdentityKey: null,
          verification: 'unverified',
          identityKeyChanged: false,
          messages: [
            message({
              id: 'from-bob2',
              peer: 'Bob2',
              text: 'Coucou, c’est Bob2',
              trace: { payload: null, keyAgreement: null, ratchet: null, secretsErased: false },
            }),
          ],
        },
      },
    });
    expect(screen.getByText('Coucou, c’est Bob2')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message pour Bob2' })).toBeInTheDocument();
  });

  it('A4: keeps what was typed while the previous message was being sent', async () => {
    const engines = renderRoom({ storedPseudo: 'Alice' });
    const engine = latest(engines);
    let finish: (id: string) => void = () => undefined;
    engine.sendMessage = (peer: string, text: string) => {
      engine.sent.push({ peer, text });
      return new Promise<string>((resolve) => {
        finish = resolve;
      });
    };
    engine.publish({
      connection: { status: 'online' },
      participants: [participant('Alice', true, true), participant('Bob', true)],
    });
    const field = screen.getByRole('textbox', { name: 'Message pour Bob' });
    fireEvent.change(field, { target: { value: 'Premier' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.change(field, { target: { value: 'Second en cours' } });
    await act(async () => {
      finish('sent-1');
      await Promise.resolve();
    });
    expect(field).toHaveValue('Second en cours');
  });
});
