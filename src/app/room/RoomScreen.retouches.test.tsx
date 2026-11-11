/**
 * Non-regression tests of fixes found by the end-to-end tester: a pseudo too
 * long told apart from a bad character, a neutral label for a message
 * received twice, presence unknown while disconnected, a refused tab
 * identity forgotten, and the label of an impossible device clock.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConversationError } from '../../features/conversation/index.ts';
import { LanguageProvider } from '../../features/i18n/index.ts';
import { TAB_IDENTITY_STORAGE_KEY } from '../../features/keystore/index.ts';
import { PSEUDO_PATTERN } from '../../shared/limits.ts';
import { PSEUDO_MAX_LENGTH, validatePseudo } from './room-view.ts';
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

/**
 * Renders the room with a tab storage that may already hold Alice.
 *
 * @param stored - Whether the tab remembers Alice in this room.
 * @returns The engines built (live list) and the storage entries.
 */
function renderRoom(stored: boolean) {
  const { factory, engines } = fakeEngineFactory();
  const entries = new Map<string, string>(
    stored
      ? [[TAB_IDENTITY_STORAGE_KEY, JSON.stringify({ roomId: ROOM_ID, pseudo: 'Alice' })]]
      : [],
  );
  render(
    <LanguageProvider>
      <RoomScreen
        roomId={ROOM_ID}
        roomCreated={false}
        engineFactory={factory}
        tabStorage={{
          getItem: (key) => entries.get(key) ?? null,
          setItem: (key, value) => {
            entries.set(key, value);
          },
          removeItem: (key) => {
            entries.delete(key);
          },
        }}
      />
    </LanguageProvider>,
  );
  return { engines, entries };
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

describe('pseudo length', () => {
  it('matches the shared format', () => {
    expect(PSEUDO_PATTERN.test('a'.repeat(PSEUDO_MAX_LENGTH))).toBe(true);
    expect(PSEUDO_PATTERN.test('a'.repeat(PSEUDO_MAX_LENGTH + 1))).toBe(false);
    expect(validatePseudo('a'.repeat(PSEUDO_MAX_LENGTH + 1))).toBe('tooLong');
    expect(validatePseudo('Éve')).toBe('invalid');
  });

  it('explains a pseudo of 25 valid characters as too long', () => {
    renderRoom(false);
    fireEvent.click(screen.getByRole('radio', { name: /Autre pseudo/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Votre pseudo' }), {
      target: { value: 'abcdefghijklmnopqrstuvwxy' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Entrer dans la salle' }));

    expect(
      screen.getByText('Ce pseudo est trop long : 24 caractères au plus.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/caractère refusé/)).not.toBeInTheDocument();
  });
});

describe('room states', () => {
  it('labels a message received twice without calling it a replay', () => {
    const { engines } = renderRoom(true);
    latest(engines).publish({
      connection: { status: 'online' },
      participants: [participant('Alice', true, true), participant('Bob', true)],
      conversations: {
        Bob: conversationOf('Bob', [
          message({ id: 'twice', status: 'rejected', text: null, rejection: 'DUPLICATE_MESSAGE' }),
        ]),
      },
    });

    expect(
      screen.getByText(
        'Message rejeté : il avait déjà été reçu une fois : ce second exemplaire n’est pas déchiffré.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/rejeu/)).not.toBeInTheDocument();
  });

  it('shows presence as unknown while the tab is not connected', () => {
    const { engines } = renderRoom(true);
    const engine = latest(engines);
    engine.publish({
      connection: { status: 'online' },
      participants: [participant('Alice', true, true), participant('Bob', true)],
    });
    expect(screen.getByText('Bob en ligne')).toBeInTheDocument();

    engine.connect({
      status: 'reconnecting',
      attempt: 1,
      retryInMs: 2000,
      cause: 'connection-lost',
    });

    expect(screen.queryByText('Bob en ligne')).not.toBeInTheDocument();
    expect(screen.getByText('Bob : présence inconnue')).toBeInTheDocument();
  });

  it('forgets a tab identity refused as taken and explains it on the form', () => {
    const { engines, entries } = renderRoom(true);
    latest(engines).connect({ status: 'closed', reason: { kind: 'pseudo-taken' } });

    expect(entries.has(TAB_IDENTITY_STORAGE_KEY)).toBe(false);
    expect(screen.getByText(/« Alice » est déjà utilisé dans cette salle/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Entrer comme/ })).toBeInTheDocument();
  });

  it('explains an impossible device clock when sending', async () => {
    const { engines } = renderRoom(true);
    const engine = latest(engines);
    engine.sendMessage = () =>
      Promise.reject(new ConversationError('INVALID_SENDING_TIME', 'Clock out of range.'));
    engine.publish({
      connection: { status: 'online' },
      participants: [participant('Alice', true, true), participant('Bob', true)],
    });
    const field = screen.getByRole('textbox', { name: 'Message pour Bob' });
    fireEvent.change(field, { target: { value: 'Bonjour' } });

    await act(async () => {
      fireEvent.keyDown(field, { key: 'Enter' });
      await Promise.resolve();
    });

    await vi.waitFor(() => {
      expect(
        screen.getByText(/L’horloge de cet appareil donne une date impossible/),
      ).toBeInTheDocument();
    });
  });
});
