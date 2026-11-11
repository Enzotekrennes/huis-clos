/**
 * Component tests of the server view in the room screen: one store per
 * relay access of the engine, started only while the panel is visible, the
 * relay's tables and journal shown as they are (D9), the error, stale and
 * truncated states, the relay's malicious mode, the layouts (column, dock,
 * tabs), and an intruder kept out of the choice of a correspondent.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LanguageProvider } from '../../features/i18n/index.ts';
import { TAB_IDENTITY_STORAGE_KEY } from '../../features/keystore/index.ts';
import type { ServerViewEnvelope, ServerViewParticipant } from '../../shared/frames.ts';
import { RoomScreen } from './RoomScreen.tsx';
import {
  FakeServerViewRelay,
  conversationOf,
  fakeEngineFactory,
  message,
  participant,
  type FakeEngine,
} from './test-support.ts';

/** A valid room identifier. */
const ROOM_ID = 'IeICPRuCyUkmLY-SatAD_Q';

/** Identity key of Alice as the relay stores it (base64url). */
const ALICE_IDENTITY = 'v2b2oIXyjq52CHpafwxsFQp06ScBFSRAsCJN4KxDctg';

/** Identifier of an envelope, as the relay gives it. */
const ENVELOPE_ID = 'd8660a4e-0f2b-4c1e-9a77-3b1f0c2d4e5f';

/**
 * A participant row of the relay's table.
 *
 * @param pseudo - Pseudo.
 * @param change - Fields to override.
 * @returns The row.
 */
function row(pseudo: string, change: Partial<ServerViewParticipant> = {}): ServerViewParticipant {
  return {
    pseudo,
    role: 'member',
    identityKey: pseudo === 'Alice' ? ALICE_IDENTITY : `${pseudo}-identity-key`,
    signedPrekey: { id: 1, publicKey: `${pseudo}-signed-prekey`, signature: 'sig' },
    oneTimePrekeyCount: 9,
    oneTimePrekeyIds: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    registeredAt: 0,
    ...change,
  };
}

/**
 * An envelope row of the relay's table.
 *
 * @param change - Fields to override.
 * @returns The row.
 */
function envelope(change: Partial<ServerViewEnvelope> = {}): ServerViewEnvelope {
  return {
    id: ENVELOPE_ID,
    sender: 'Alice',
    recipient: 'Bob',
    payloadBytes: 148,
    receivedAt: Date.UTC(2026, 10, 11, 13, 5, 41),
    payloadPreview: 'AQEZnjdK9Q',
    payloadTruncated: false,
    ...change,
  };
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
 * Renders Alice's room with a fake engine whose relay access is given.
 *
 * @returns Alice's engine and its relay access.
 */
function renderAlice(): { engine: FakeEngine; relay: FakeServerViewRelay } {
  const { factory, engines } = fakeEngineFactory();
  const relay = new FakeServerViewRelay();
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
  // The real engine hands its relay access out once its client exists.
  engine.serverViewRelay = relay;
  engine.publish({
    connection: { status: 'online' },
    participants: [participant('Alice', true, true), participant('Bob', false)],
  });
  return { engine, relay };
}

/**
 * The server view panel.
 *
 * @returns The landmark.
 */
function panel(): HTMLElement {
  return screen.getByRole('complementary', { name: /Vue serveur/ });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('server view', () => {
  it('asks the relay for its tables once and shows the public keys of Alice, nothing else', () => {
    const { engine, relay } = renderAlice();
    engine.publish({
      conversations: {
        Bob: conversationOf('Bob', [
          message({ id: 'm', direction: 'sent', status: 'sent', text: 'Texte secret' }),
        ]),
      },
    });
    expect(relay.requests.subscribe).toBe(1);
    expect(within(panel()).getByText('Connexion au relais…')).toBeInTheDocument();

    relay.snapshot({
      room: { createdAt: 0, lastActivityAt: 0, impersonationTarget: null },
      participants: [row('Alice')],
      envelopes: [],
      envelopeTotal: 0,
      envelopesTruncated: false,
    });

    const view = within(panel());
    expect(view.getByText(ALICE_IDENTITY)).toBeInTheDocument();
    expect(view.getByText('Alice-signed-prekey')).toBeInTheDocument();
    expect(view.getByText('pré-clé signée n°1')).toBeInTheDocument();
    expect(view.getByText('9 clés à usage unique en réserve')).toBeInTheDocument();
    expect(view.getByText('Aucune enveloppe en attente.')).toBeInTheDocument();
    expect(panel()).not.toHaveTextContent('Texte secret');
  });

  it('shows a pending envelope with its opaque preview, then drops it on acknowledgement', () => {
    const { relay } = renderAlice();
    relay.snapshot({
      room: { createdAt: 0, lastActivityAt: 0 },
      participants: [row('Alice'), row('Bob')],
      envelopes: [envelope({ payloadPreview: 'AQEZnjdK9QxyZ', payloadTruncated: true })],
      envelopeTotal: 1,
      envelopesTruncated: false,
    });

    const view = within(panel());
    expect(view.getByText('Enveloppes en attente (1)')).toBeInTheDocument();
    expect(view.getByText('AQEZnjdK9QxyZ…')).toBeInTheDocument();
    expect(view.getByText('aperçu : 13 premiers caractères')).toBeInTheDocument();
    expect(view.getByText('Alice › Bob')).toBeInTheDocument();
    expect(view.getByText('148 o')).toBeInTheDocument();

    relay.event({ kind: 'envelope.delivered', id: ENVELOPE_ID, recipient: 'Bob' });
    relay.event({ kind: 'envelope.acknowledged', id: ENVELOPE_ID, recipient: 'Bob' });

    expect(view.getByText('Enveloppes en attente (0)')).toBeInTheDocument();
    expect(view.queryByText('AQEZnjdK9QxyZ…')).not.toBeInTheDocument();
    expect(view.getByText('accusé Bob #d866 · supprimée')).toBeInTheDocument();
    expect(view.getByText('remise à Bob #d866')).toBeInTheDocument();
  });

  it('says when the snapshot lists only the most recent envelopes', () => {
    const { relay } = renderAlice();
    relay.snapshot({
      room: { createdAt: 0, lastActivityAt: 0 },
      participants: [row('Alice')],
      envelopes: [envelope()],
      envelopeTotal: 25,
      envelopesTruncated: true,
    });

    expect(within(panel()).getByText('Les 1 plus récentes sur 25.')).toBeInTheDocument();
  });

  it('offers to try again when the relay is unreachable, and keeps the last view marked stale', () => {
    const { relay } = renderAlice();
    relay.snapshot({
      room: { createdAt: 0, lastActivityAt: 0 },
      participants: [row('Alice')],
      envelopes: [],
      envelopeTotal: 0,
      envelopesTruncated: false,
    });

    relay.connect({
      status: 'reconnecting',
      attempt: 1,
      retryInMs: 1000,
      cause: 'connection-lost',
    });

    const view = within(panel());
    expect(view.getByText(/Relais injoignable/)).toBeInTheDocument();
    expect(view.getByText('Dernier état connu, en attente d’une vue à jour.')).toBeInTheDocument();
    expect(view.getByText(ALICE_IDENTITY)).toBeInTheDocument();
    fireEvent.click(view.getByRole('button', { name: 'Réessayer' }));
    expect(relay.requests.subscribe).toBe(2);
  });

  it('during the daily quota, says the quota and when the relay resumes, as the banner does', () => {
    const { engine, relay } = renderAlice();
    const quota = {
      status: 'reconnecting',
      attempt: 1,
      retryInMs: 60_000,
      cause: 'connect-failed',
      diagnosis: 'quota-exceeded',
      paused: true,
      resumesAt: Date.UTC(2026, 10, 12),
      canRetryNow: true,
    } as const;
    engine.publish({ connection: quota });
    relay.connect(quota);

    const status = within(panel()).getByRole('status');
    // The local hour depends on the time zone of the machine; the UTC hour does not.
    expect(status).toHaveTextContent(
      /^Limite gratuite quotidienne du relais atteinte : la vue reviendra quand la démo reprendra, à \d{2}:\d{2}, heure locale \(00:00 UTC\)\./,
    );
    expect(status).not.toHaveTextContent(/injoignable/);
  });

  it('in an ordinary outage, keeps saying the relay is unreachable', () => {
    const { engine, relay } = renderAlice();
    const outage = {
      status: 'reconnecting',
      attempt: 1,
      retryInMs: 1000,
      cause: 'connect-failed',
      diagnosis: 'relay-unreachable',
      paused: false,
      resumesAt: null,
      canRetryNow: true,
    } as const;
    engine.publish({ connection: outage });
    relay.connect(outage);

    const status = within(panel()).getByRole('status');
    expect(status).toHaveTextContent(/^Relais injoignable\./);
    expect(status).not.toHaveTextContent(/quota|Limite/);
  });

  it('does not offer to try again once the relay connection is closed for good', () => {
    const { relay } = renderAlice();
    relay.connect({ status: 'closed', reason: { kind: 'client-closed' } });

    const view = within(panel());
    expect(view.getByText(/Connexion au relais fermée/)).toBeInTheDocument();
    expect(view.queryByRole('button', { name: 'Réessayer' })).not.toBeInTheDocument();
  });

  it('shows the malicious mode and the intruder as the relay tells them', () => {
    const { relay } = renderAlice();
    relay.snapshot({
      room: { createdAt: 0, lastActivityAt: 0, impersonationTarget: 'Bob' },
      participants: [row('Alice'), row('Bob'), row('Mallory', { role: 'intruder' })],
      envelopes: [],
      envelopeTotal: 0,
      envelopesTruncated: false,
    });
    relay.event({ kind: 'impersonation.started', intruder: 'Mallory', target: 'Bob' });
    relay.event({
      kind: 'bundle.served',
      requester: 'Alice',
      target: 'Bob',
      oneTimePrekeyId: 4,
      substitutedBy: 'Mallory',
    });
    relay.event({
      kind: 'envelope.delivered',
      id: ENVELOPE_ID,
      recipient: 'Mallory',
      addressedTo: 'Bob',
    });

    const view = within(panel());
    expect(
      view.getByText(/Mode malveillant : le relais sert les clés de l’intrus/),
    ).toBeInTheDocument();
    expect(view.getByText('intrus')).toBeInTheDocument();
    expect(
      view.getByText('mode malveillant · Mallory se fait passer pour Bob'),
    ).toBeInTheDocument();
    expect(
      view.getByText(
        'lot de Bob remis à Alice · clé n°4 supprimée · remplacé par le lot de Mallory',
      ),
    ).toBeInTheDocument();
    expect(
      view.getByText('remise à Mallory #d866 · détournée, destinée à Bob'),
    ).toBeInTheDocument();
  });
});

describe('layouts', () => {
  it('below 640 px, runs the view only while its tab is selected', () => {
    viewport(375);
    const { relay } = renderAlice();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    expect(relay.requests.subscribe).toBe(0);

    fireEvent.click(screen.getByRole('tab', { name: /Vue serveur/ }));
    expect(screen.getByRole('tab', { name: /Vue serveur/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(relay.requests.subscribe).toBe(1);
    expect(screen.queryByRole('textbox', { name: 'Message pour Bob' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Conversation' }));
    expect(relay.requests.unsubscribe).toBe(1);
    expect(screen.getByRole('textbox', { name: 'Message pour Bob' })).toBeInTheDocument();
  });

  it('below 640 px, follows the tabs pattern: roving focus, arrow keys, Home, End, existing panels', () => {
    viewport(375);
    const { relay } = renderAlice();
    const conversation = screen.getByRole('tab', { name: 'Conversation' });
    const server = screen.getByRole('tab', { name: /Vue serveur/ });
    // Only the chosen tab is in the Tab order, and each tab controls a panel that exists.
    expect(conversation).toHaveAttribute('tabindex', '0');
    expect(server).toHaveAttribute('tabindex', '-1');
    for (const tab of [conversation, server]) {
      const controlled = document.getElementById(tab.getAttribute('aria-controls') ?? '');
      expect(controlled).not.toBeNull();
      expect(controlled).toHaveAttribute('role', 'tabpanel');
      expect(controlled).toHaveAttribute('aria-labelledby', tab.id);
    }
    // The page keeps its main landmark around the conversation panel.
    expect(screen.getByRole('main')).toContainElement(
      document.getElementById(conversation.getAttribute('aria-controls') ?? ''),
    );

    conversation.focus();
    fireEvent.keyDown(conversation, { key: 'ArrowRight' });
    expect(server).toHaveAttribute('aria-selected', 'true');
    expect(server).toHaveFocus();
    expect(server).toHaveAttribute('tabindex', '0');
    expect(conversation).toHaveAttribute('tabindex', '-1');
    expect(relay.requests.subscribe).toBe(1);

    fireEvent.keyDown(server, { key: 'ArrowRight' });
    expect(conversation).toHaveAttribute('aria-selected', 'true');
    expect(conversation).toHaveFocus();
    fireEvent.keyDown(conversation, { key: 'ArrowLeft' });
    expect(server).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(server, { key: 'Home' });
    expect(conversation).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(conversation, { key: 'End' });
    expect(server).toHaveAttribute('aria-selected', 'true');
    // Other keys are left to the browser.
    fireEvent.keyDown(server, { key: 'ArrowDown' });
    expect(server).toHaveAttribute('aria-selected', 'true');
  });

  it('from 640 to 1023 px, docks the view and stops it when collapsed', () => {
    viewport(768);
    const { relay } = renderAlice();
    expect(relay.requests.subscribe).toBe(1);

    const toggle = screen.getByRole('button', { name: /Vue serveur/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(relay.requests.unsubscribe).toBe(1);
  });

  it('from 1024 px, shows the column without a collapse control', () => {
    viewport(1440);
    renderAlice();

    expect(panel()).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Vue serveur/ })).not.toBeInTheDocument();
  });
});

describe('intruder', () => {
  it('is kept out of the choice of a correspondent', () => {
    const { engine } = renderAlice();
    engine.publish({
      participants: [
        participant('Alice', true, true),
        participant('Bob', true),
        participant('Mallory', true, false, 'intruder'),
      ],
    });

    expect(screen.queryByRole('combobox', { name: 'Correspondant' })).not.toBeInTheDocument();
    expect(screen.getByText('Bob en ligne')).toBeInTheDocument();
    // Never a correspondent: only the announcement of the demonstration names it.
    expect(screen.getAllByText(/Mallory/).map((element) => element.textContent)).toEqual([
      'Un intrus est dans la salle : Mallory',
    ]);
  });
});
