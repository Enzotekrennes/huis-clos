/**
 * Identity verification and the intruder role on the room screens, with a
 * fake engine: the header status (three statuses told by icon and words),
 * the safety number panel (asked of the store on opening, marking, "they
 * differ", key changed since verification), the intruder announced to the
 * members, the intruder's own tab, and the intruder choice at entry with the
 * relay's refusals.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LanguageProvider } from '../../features/i18n/index.ts';
import { TAB_IDENTITY_STORAGE_KEY } from '../../features/keystore/index.ts';
import { computeSafetyNumber } from '../../protocol/fingerprint/index.ts';
import { asEd25519PublicKey } from '../../protocol/primitives/index.ts';
import { INTRUDER_TARGET_STORAGE_KEY } from './intruder-target.ts';
import { RoomScreen } from './RoomScreen.tsx';
import {
  conversationOf,
  fakeEngineFactory,
  installDialogStandIn,
  message,
  participant,
  type FakeEngine,
} from './test-support.ts';

/** A valid room identifier. */
const ROOM_ID = 'IeICPRuCyUkmLY-SatAD_Q';

/** Identity keys of the test: Alice, Bob, and the intruder. */
const KEYS = {
  alice: asEd25519PublicKey(new Uint8Array(32).fill(1)),
  bob: asEd25519PublicKey(new Uint8Array(32).fill(2)),
  intruder: asEd25519PublicKey(new Uint8Array(32).fill(3)),
};

/** Accessible name of the safety number in the panel. */
const NUMBER_LABEL = 'Numéro de sécurité, 12 groupes de 5 chiffres';

/**
 * The safety number of Alice with another key, as the panel reads.
 *
 * @param other - Identity key of the correspondent.
 * @returns The 12 groups, separated by spaces.
 */
function numberOf(other: Uint8Array): string {
  return computeSafetyNumber(KEYS.alice, asEd25519PublicKey(other)).groups.join(' ');
}

/**
 * Makes `matchMedia` answer as a screen of a given width.
 *
 * @param width - Viewport width in CSS pixels.
 */
function viewport(width: number): void {
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0);
    return {
      matches: width >= min,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
  });
}

/**
 * A `sessionStorage` stand-in holding the given entries.
 *
 * @param entries - Initial keys and values.
 * @returns The storage and its map.
 */
function storageWith(entries: Record<string, string>) {
  const map = new Map(Object.entries(entries));
  return {
    map,
    storage: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
      removeItem: (key: string) => {
        map.delete(key);
      },
    },
  };
}

/**
 * Renders a tab of the room already joined, online, with Bob in the room.
 *
 * @param pseudo - Pseudo of the tab.
 * @param extra - More `sessionStorage` entries (an intruder target).
 * @returns The engine of the tab.
 */
function renderTab(pseudo = 'Alice', extra: Record<string, string> = {}): FakeEngine {
  const { factory, engines } = fakeEngineFactory();
  const { storage } = storageWith({
    [TAB_IDENTITY_STORAGE_KEY]: JSON.stringify({ roomId: ROOM_ID, pseudo }),
    ...extra,
  });
  render(
    <LanguageProvider>
      <RoomScreen
        roomId={ROOM_ID}
        roomCreated={false}
        engineFactory={factory}
        tabStorage={storage}
      />
    </LanguageProvider>,
  );
  const engine = engines.at(-1);
  if (engine === undefined) {
    throw new Error('No engine was built.');
  }
  engine.publish({
    connection: { status: 'online' },
    localIdentityKey: KEYS.alice,
    participants: [participant(pseudo, true, true), participant('Bob', true)],
    conversations: {
      Bob: {
        ...conversationOf('Bob', []),
        hasSession: false,
        verification: null,
        sessionRole: null,
      },
    },
  });
  return engine;
}

/**
 * Gives the tab a session with Bob under a key.
 *
 * @param engine - Engine of the tab.
 * @param key - Identity key of the session.
 * @param verification - Verification status the engine reports.
 */
function openSession(
  engine: FakeEngine,
  key: Uint8Array,
  verification: 'verified' | 'unverified' = 'unverified',
): void {
  engine.publish({
    conversations: {
      Bob: {
        ...conversationOf('Bob', [message({ id: 'r1', text: 'Salut' })]),
        peerIdentityKey: asEd25519PublicKey(key),
        verification,
      },
    },
  });
}

/**
 * The header status button.
 *
 * @returns The button.
 */
function headerStatus(): HTMLElement {
  return screen.getByRole('button', { name: /^Numéro de sécurité avec Bob/ });
}

/**
 * The side panel of the safety number (from 1024 px).
 *
 * @returns The landmark.
 */
function sidePanel(): HTMLElement {
  return screen.getByRole('complementary', { name: 'Numéro de sécurité avec Bob' });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  installDialogStandIn();
  viewport(1440);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('header status and safety number panel', () => {
  it('asks the relay for the key on opening, without a session, and only lets it be compared', async () => {
    const engine = renderTab();
    engine.relayKeys.set('Bob', KEYS.intruder);
    expect(headerStatus()).toHaveTextContent('Non vérifié');
    expect(headerStatus().querySelector('.verify-badge--unverified')).not.toBeNull();

    fireEvent.click(headerStatus());

    expect(engine.lookups).toEqual(['Bob']);
    const panel = sidePanel();
    await waitFor(() => {
      expect(within(panel).getByLabelText(NUMBER_LABEL)).toHaveTextContent(numberOf(KEYS.intruder));
    });
    expect(
      within(panel).getByText(/calculé avec la clé que le relais annonce pour Bob/),
    ).toBeInTheDocument();
    const mark = within(panel).getByRole('button', { name: /Identiques\s: marquer comme vérifié/ });
    expect(mark).toBeDisabled();
    expect(mark).toHaveAccessibleDescription(/possible après le premier message/);
  });

  it('is busy while the key is asked of the relay, shows no number meanwhile, and settles on the answer', async () => {
    const engine = renderTab();
    let answer: (key: typeof KEYS.bob) => void = () => undefined;
    vi.spyOn(engine, 'requestPeerIdentityKey').mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );

    fireEvent.click(headerStatus());

    const panel = sidePanel().querySelector('.verify');
    await waitFor(() => {
      expect(panel).toHaveAttribute('aria-busy', 'true');
    });
    expect(
      within(sidePanel()).getByText('Demande de la clé d’identité de Bob au relais…'),
    ).toBeInTheDocument();
    expect(within(sidePanel()).queryByLabelText(NUMBER_LABEL)).toBeNull();

    answer(KEYS.bob);
    await waitFor(() => {
      expect(within(sidePanel()).getByLabelText(NUMBER_LABEL)).toHaveTextContent(
        numberOf(KEYS.bob),
      );
    });
    expect(panel).not.toHaveAttribute('aria-busy');
  });

  it('is not busy once the relay said it cannot answer: a failure is an answer', async () => {
    const engine = renderTab();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    engine.relayKeys.set('Bob', new Error('offline'));

    fireEvent.click(headerStatus());

    await within(sidePanel()).findByRole('button', { name: 'Réessayer' });
    expect(sidePanel().querySelector('.verify')).not.toHaveAttribute('aria-busy');
  });

  it('offers to try again when the relay does not answer the lookup', async () => {
    const engine = renderTab();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    engine.relayKeys.set('Bob', new Error('offline'));

    fireEvent.click(headerStatus());

    const retry = await within(sidePanel()).findByRole('button', { name: 'Réessayer' });
    engine.relayKeys.set('Bob', KEYS.bob);
    fireEvent.click(retry);
    await waitFor(() => {
      expect(within(sidePanel()).getByLabelText(NUMBER_LABEL)).toHaveTextContent(
        numberOf(KEYS.bob),
      );
    });
    expect(engine.lookups).toEqual(['Bob', 'Bob']);
  });

  it('marks the number of the session as verified, which the header says with another icon', async () => {
    const engine = renderTab();
    openSession(engine, KEYS.bob);
    fireEvent.click(headerStatus());
    const panel = sidePanel();
    expect(within(panel).getByLabelText(NUMBER_LABEL)).toHaveTextContent(numberOf(KEYS.bob));
    // With a session nothing is asked of the relay.
    expect(engine.lookups).toEqual([]);

    fireEvent.click(within(panel).getByRole('button', { name: /marquer comme vérifié/ }));

    await waitFor(() => {
      expect(headerStatus()).toHaveTextContent('Vérifié');
    });
    expect(engine.verifiedKeys.get('Bob')).toEqual(KEYS.bob);
    expect(headerStatus().querySelector('.verify-badge--verified')).not.toBeNull();
    expect(
      within(sidePanel()).getByRole('button', { name: 'Retirer la vérification' }),
    ).toBeInTheDocument();
  });

  it('turns "they differ" into the mismatch status, its explanation, and back on "compare again"', () => {
    const engine = renderTab();
    openSession(engine, KEYS.intruder);
    fireEvent.click(headerStatus());

    fireEvent.click(within(sidePanel()).getByRole('button', { name: 'Ils diffèrent' }));

    expect(headerStatus()).toHaveTextContent('Discordant');
    expect(headerStatus().querySelector('.verify-badge--mismatch')).not.toBeNull();
    const panel = sidePanel();
    expect(within(panel).getByText('Les deux numéros diffèrent')).toBeInTheDocument();
    expect(within(panel).getByText(/un intermédiaire a pu la substituer/)).toBeInTheDocument();
    expect(within(panel).getByText('Pourquoi ?')).toBeInTheDocument();

    fireEvent.click(within(panel).getByRole('button', { name: 'Comparer à nouveau' }));
    expect(headerStatus()).toHaveTextContent('Non vérifié');
  });

  it('alerts when a verified key changed, with both numbers and the steps to follow', () => {
    const engine = renderTab();
    // Alice had verified the key the intruder's relay gave her; Bob's real
    // key now holds the session.
    engine.verifiedKeys.set('Bob', KEYS.intruder);
    openSession(engine, KEYS.bob);

    const alert = screen.getAllByRole('alert').find((region) => region.textContent !== '');
    if (alert === undefined) {
      throw new Error('No alert was raised.');
    }
    expect(alert).toHaveTextContent('La clé d’identité de Bob a changé');
    expect(headerStatus()).toHaveTextContent('Clé changée');
    expect(headerStatus().querySelector('.verify-badge--key-changed')).not.toBeNull();

    fireEvent.click(within(alert).getByRole('button', { name: 'Comparer le nouveau numéro' }));

    const panel = sidePanel();
    expect(within(panel).getByLabelText('Numéro vérifié auparavant')).toHaveTextContent(
      numberOf(KEYS.intruder),
    );
    expect(within(panel).getByLabelText('Nouveau numéro')).toHaveTextContent(numberOf(KEYS.bob));
    expect(within(panel).getAllByRole('listitem')).toHaveLength(3);
    expect(
      within(panel).getByRole('button', { name: /marquer le nouveau numéro comme vérifié/ }),
    ).toBeEnabled();
  });

  it('opens a full-screen dialog below 1024 px, from the "More" menu below 640 px', () => {
    viewport(375);
    const engine = renderTab();
    openSession(engine, KEYS.bob);
    fireEvent.click(screen.getByRole('button', { name: 'Plus d’options' }));

    fireEvent.click(
      screen.getByRole('button', { name: /^Numéro de sécurité avec Bob\s: Non vérifié/ }),
    );

    const dialog = screen.getByRole('dialog', { name: 'Numéro de sécurité avec Bob' });
    expect(dialog).toHaveClass('dialog--full');
    expect(within(dialog).getByLabelText(NUMBER_LABEL)).toHaveTextContent(numberOf(KEYS.bob));
    expect(screen.queryByRole('complementary', { name: /Numéro de sécurité/ })).toBeNull();
  });
});

describe('intruder', () => {
  it('is announced to the members, never offered as a correspondent, and can be hidden', () => {
    const engine = renderTab();
    engine.publish({
      participants: [
        participant('Alice', true, true),
        participant('Bob', true),
        participant('Mallory', true, false, 'intruder'),
      ],
    });

    expect(screen.getByText('Un intrus est dans la salle : Mallory')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Correspondant' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Masquer' }));
    expect(screen.queryByText(/Un intrus est dans la salle/)).toBeNull();
  });

  it('shows its role in its own tab and tags every received message as intercepted', () => {
    const engine = renderTab('Intrus', {
      [INTRUDER_TARGET_STORAGE_KEY]: JSON.stringify({
        roomId: ROOM_ID,
        pseudo: 'Intrus',
        target: 'Bob',
      }),
    });
    expect(engine.options).toEqual({ intruder: { target: 'Bob' } });
    engine.publish({
      participants: [participant('Intrus', true, true, 'intruder'), participant('Alice', true)],
      conversations: {
        Alice: conversationOf('Alice', [
          message({ id: 'r1', peer: 'Alice', text: 'Le code est 4512' }),
        ]),
      },
    });

    expect(screen.getByRole('region', { name: 'Vous êtes l’intrus' })).toHaveTextContent(
      'messages destinés à Bob',
    );
    expect(screen.getByText('Intercepté, destiné à Bob')).toBeInTheDocument();
    expect(screen.queryByText(/Un intrus est dans la salle/)).toBeNull();
  });

  it('once it wrote to a member, its message is announced and shown by "Show the conversation"', () => {
    const engine = renderTab();
    const intruder = participant('Intrus', true, false, 'intruder');
    engine.publish({
      participants: [participant('Alice', true, true), participant('Bob', true), intruder],
      conversations: {
        Bob: conversationOf('Bob', [message({ id: 'b1', peer: 'Bob', text: 'Salut' })]),
      },
    });
    expect(screen.getByText('Salut')).toBeInTheDocument();

    engine.publish({
      participants: [participant('Alice', true, true), participant('Bob', true), intruder],
      conversations: {
        Bob: conversationOf('Bob', [message({ id: 'b1', peer: 'Bob', text: 'Salut' })]),
        Intrus: conversationOf('Intrus', [
          // A live message, not history restored after a reload: it is news.
          message({
            id: 'i1',
            peer: 'Intrus',
            text: 'Je suis le vrai Bob',
            trace: { payload: null, keyAgreement: null, ratchet: null, secretsErased: false },
          }),
        ]),
      },
    });
    // The thread shown does not move by itself: the message is announced.
    expect(screen.getByText('Salut')).toBeInTheDocument();
    expect(screen.queryByText('Je suis le vrai Bob')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Afficher la conversation' }));

    expect(screen.getByText('Je suis le vrai Bob')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message pour Intrus' })).toBeInTheDocument();
    expect(screen.queryByText(/Nouveau message de/)).toBeNull();
  });
});

describe('intruder choice at entry', () => {
  /**
   * Renders the entry form of a room this tab has not joined.
   *
   * @returns The factory's engines and the storage map.
   */
  function renderEntry() {
    const { factory, engines } = fakeEngineFactory();
    const { storage, map } = storageWith({});
    render(
      <LanguageProvider>
        <RoomScreen
          roomId={ROOM_ID}
          roomCreated={false}
          engineFactory={factory}
          tabStorage={storage}
        />
      </LanguageProvider>,
    );
    return { engines, map };
  }

  it('declares the intruder and its target, and says what it sets off', () => {
    const { engines, map } = renderEntry();
    fireEvent.click(screen.getByText('Rôle avancé : l’intrus'));
    fireEvent.click(screen.getByRole('radio', { name: /^Intrus/ }));

    expect(screen.getByRole('radio', { name: 'Bob' })).toBeChecked();
    expect(
      screen.getByText(/Il remet les clés publiques de l’intrus à quiconque demande celles de Bob/),
    ).toBeInTheDocument();
    expect(screen.getByText(/La salle reste dans cet état jusqu’à sa purge/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: 'Alice' }));
    fireEvent.click(screen.getByRole('button', { name: 'Entrer comme Intrus' }));

    const engine = engines.at(-1);
    expect(engine?.identity).toEqual({ roomId: ROOM_ID, pseudo: 'Intrus' });
    expect(engine?.options).toEqual({ intruder: { target: 'Alice' } });
    expect(JSON.parse(map.get(INTRUDER_TARGET_STORAGE_KEY) ?? 'null')).toEqual({
      roomId: ROOM_ID,
      pseudo: 'Intrus',
      target: 'Alice',
    });
  });

  it.each([
    ['INVALID_INTRUDER_TARGET', /« Bob » n’est pas inscrit dans cette salle/],
    ['INTRUDER_ALREADY_PRESENT', /Cette salle a déjà son intrus/],
    ['ROLE_MISMATCH', /« Intrus » est déjà inscrit dans cette salle avec un autre rôle/],
  ] as const)('explains the refusal %s on the entry form', (code, text) => {
    const { engines, map } = renderEntry();
    fireEvent.click(screen.getByText('Rôle avancé : l’intrus'));
    fireEvent.click(screen.getByRole('radio', { name: /^Intrus/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Entrer comme Intrus' }));

    engines.at(-1)?.connect({ status: 'closed', reason: { kind: 'rejected', code } });

    expect(screen.getByText(text)).toHaveAttribute('role', 'alert');
    expect(screen.getByRole('radio', { name: /^Intrus/ })).toBeChecked();
    expect(map.has(INTRUDER_TARGET_STORAGE_KEY)).toBe(false);
  });

  it('says the room already has its intruder when the pseudo of the intruder is refused as taken', () => {
    const { engines, map } = renderEntry();
    fireEvent.click(screen.getByText('Rôle avancé : l’intrus'));
    fireEvent.click(screen.getByRole('radio', { name: /^Intrus/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Entrer comme Intrus' }));

    engines.at(-1)?.connect({ status: 'closed', reason: { kind: 'pseudo-taken' } });

    expect(screen.getByText(/Cette salle a déjà son intrus/)).toHaveAttribute('role', 'alert');
    expect(screen.getByText(/Cette salle a déjà son intrus/)).toHaveTextContent(
      'Cette salle a déjà son intrus : il ne peut y en avoir qu’un. Entrez comme participant.',
    );
    expect(screen.queryByText(/Choisissez un autre pseudo/)).toBeNull();
    expect(screen.getByRole('radio', { name: /^Intrus/ })).toBeChecked();
    expect(map.has(INTRUDER_TARGET_STORAGE_KEY)).toBe(false);
  });

  it('refuses an intruder aimed at its own pseudo, saying so, before anything is sent', () => {
    const { engines } = renderEntry();
    const before = engines.length;
    fireEvent.click(screen.getByText('Rôle avancé : l’intrus'));
    fireEvent.click(screen.getByRole('radio', { name: /^Intrus/ }));
    fireEvent.click(screen.getByRole('radio', { name: 'Autre participant' }));
    fireEvent.change(screen.getByLabelText('Pseudo de la cible'), { target: { value: 'Intrus' } });
    fireEvent.click(screen.getByRole('button', { name: 'Entrer comme Intrus' }));

    expect(
      screen.getByText(
        'L’intrus ne peut pas se viser lui-même : choisissez un participant déjà entré dans la salle.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/caractère refusé/)).toBeNull();
    expect(engines).toHaveLength(before);
  });

  it.each(['Intrus', 'Intruder'])(
    'keeps the pseudo %s for the intruder: a member cannot take it',
    (pseudo) => {
      const { engines } = renderEntry();
      const before = engines.length;
      fireEvent.click(screen.getByRole('radio', { name: /^Autre pseudo/ }));
      fireEvent.change(screen.getByLabelText('Votre pseudo'), { target: { value: pseudo } });
      fireEvent.click(screen.getByRole('button', { name: `Entrer comme ${pseudo}` }));

      expect(
        screen.getByText(new RegExp(`${pseudo} » est réservé à l’intrus`)),
      ).toBeInTheDocument();
      expect(engines).toHaveLength(before);
    },
  );
});
