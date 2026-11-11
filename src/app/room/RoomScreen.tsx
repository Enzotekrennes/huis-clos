/**
 * Everything at a room address (`/r/<roomId>`): choosing a pseudo, joining,
 * the conversation, and the screens of a room this tab cannot use.
 *
 * Exposes `RoomScreen` and its props. Decides which screen to show from the
 * tab identity and the engine state only:
 * - no identity for this room in this tab → the entry form;
 * - an identity remembered by this tab (reload) → straight to the
 *   conversation, the engine resumes with the stored keys;
 * - just submitted the form and not yet online → the form, locked, with the
 *   progress of key generation and publication;
 * - pseudo taken, or held by another tab of this browser → the form again,
 *   with the explanation, and the tab identity forgotten so a reload or a
 *   duplicated tab does not retry it;
 * - room full, expired, session taken over, storage refused, identity
 *   refused → an exit screen with its way out.
 */
import { useEffect, useState } from 'react';

import type { EngineCloseReason } from '../../features/conversation/index.ts';
import {
  clearTabIdentity,
  readTabIdentity,
  type TabIdentity,
  type TabIdentityStorage,
} from '../../features/keystore/index.ts';
import { useLanguage } from '../../features/i18n/index.ts';
import { useStrings } from '../strings.ts';
import { ConversationScreen } from './ConversationScreen.tsx';
import {
  EngineHost,
  defaultEngineFactory,
  useEngineHost,
  type EngineFactory,
  type EngineSnapshot,
} from './engine-host.ts';
import { JoinPanel } from './JoinPanel.tsx';
import { RoomErrorBoundary } from './RoomErrorBoundary.tsx';
import { RoomExit, type RoomExitReason } from './RoomExit.tsx';
import type { AppStrings } from '../strings.fr.ts';

/** Props of `RoomScreen`. */
export interface RoomScreenProps {
  /** Room identifier from the address, already validated. */
  readonly roomId: string;
  /** Whether the visitor arrived here by creating the room. */
  readonly roomCreated: boolean;
  /** Builds the conversation engine; the real one by default, a fake in tests. */
  readonly engineFactory?: EngineFactory;
  /** Where this tab remembers its identity; the browser's `sessionStorage` by default. */
  readonly tabStorage?: TabIdentityStorage;
}

/** Milliseconds in a second. */
const MS_PER_SECOND = 1000;

/** Close reasons that have their own exit screen. */
const EXIT_REASONS: readonly string[] = [
  'room-full',
  'room-expired',
  'session-replaced',
  'failed',
  'rejected',
  'left',
  'stopped',
] satisfies RoomExitReason['kind'][];

/** An engine host and how the visitor got to it. */
interface RoomSession {
  /** Host of the engine of the identity. */
  readonly host: EngineHost;
  /** `true` when the visitor just submitted the entry form, `false` on a resume. */
  readonly joined: boolean;
}

/**
 * Finds the browser's `sessionStorage`, when it can be reached.
 *
 * @returns The storage, or `undefined` when site data is blocked.
 */
function browserTabStorage(): TabIdentityStorage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    // Blocked storage: the tab will simply ask for its pseudo after a reload.
    return undefined;
  }
}

/**
 * The progress sentence of the entry form while joining, if still joining.
 *
 * @param snapshot - Snapshot of the host.
 * @param strings - Interface texts.
 * @param formatSeconds - Formats a number of seconds for the language.
 * @returns The sentence, or `null` once online or closed.
 */
function joinProgress(
  snapshot: EngineSnapshot,
  strings: AppStrings,
  formatSeconds: (seconds: number) => string,
): string | null {
  if (snapshot.hasBeenOnline) {
    return null;
  }
  const connection = snapshot.state?.connection;
  switch (connection?.status) {
    case undefined:
    case 'idle':
    case 'starting':
      return strings.join.progress.starting;
    case 'connecting':
      return strings.join.progress.connecting;
    case 'reconnecting':
      return strings.join.progress.reconnecting(
        formatSeconds(Math.ceil(connection.retryInMs / MS_PER_SECOND)),
      );
    case 'online':
    case 'closed':
      return null;
  }
}

/**
 * Tells whether a close reason has its own exit screen.
 *
 * @param reason - Close reason of the engine.
 * @returns Whether `RoomExit` explains it.
 */
function isExitReason(reason: EngineCloseReason): reason is RoomExitReason {
  return EXIT_REASONS.includes(reason.kind);
}

/**
 * Tells whether the engine closed because this tab asked it to.
 *
 * @param reason - Close reason of the engine.
 * @returns Whether it is `left` or `stopped`.
 */
function isLeaveReason(reason: EngineCloseReason): boolean {
  return reason.kind === 'left' || reason.kind === 'stopped';
}

/**
 * Renders the screen of the room for this tab.
 *
 * @returns The entry form, the conversation or an exit screen.
 * @remarks Starts the conversation engine (IndexedDB, WebSocket) once an
 *   identity is known, and stops it when the visitor leaves the address.
 */
export function RoomScreen({
  roomId,
  roomCreated,
  engineFactory = defaultEngineFactory,
  tabStorage,
}: RoomScreenProps) {
  const strings = useStrings();
  const number = new Intl.NumberFormat(useLanguage().language);
  const [session, setSession] = useState<RoomSession | null>(() => {
    const stored = readTabIdentity(tabStorage ?? browserTabStorage());
    return stored?.roomId === roomId
      ? { host: new EngineHost(stored, engineFactory), joined: false }
      : null;
  });
  const snapshot = useEngineHost(session?.host ?? null);
  const connection = snapshot.state?.connection;
  const pseudoTaken = connection?.status === 'closed' && connection.reason.kind === 'pseudo-taken';

  // A pseudo refused to this tab (taken, or held by another tab of the
  // browser, as in a duplicated tab whose identity was copied) must not be
  // retried on every load: forget it, the form explains the refusal.
  useEffect(() => {
    if (pseudoTaken) {
      clearTabIdentity(tabStorage ?? browserTabStorage());
    }
  }, [pseudoTaken, tabStorage]);

  /**
   * Starts a new engine for an identity.
   *
   * @param identity - Room and pseudo.
   * @param joined - Whether it comes from the entry form.
   */
  function open(identity: TabIdentity, joined: boolean): void {
    setSession({ host: new EngineHost(identity, engineFactory), joined });
  }

  const join = (pseudo: string) => {
    open({ roomId, pseudo }, true);
  };

  return (
    <RoomErrorBoundary resetKey={session?.host} onLeave={session?.host.leave ?? null}>
      {renderRoom()}
    </RoomErrorBoundary>
  );

  /**
   * Picks the screen for the current session and snapshot.
   *
   * @returns The entry form, the conversation or an exit screen.
   */
  function renderRoom() {
    if (session === null) {
      return <JoinPanel roomId={roomId} roomCreated={roomCreated} onJoin={join} />;
    }

    const identity = session.host.identity;
    if (connection?.status === 'closed') {
      const reason = connection.reason;
      if (reason.kind === 'pseudo-taken') {
        return (
          <JoinPanel
            roomId={roomId}
            roomCreated={roomCreated}
            onJoin={join}
            takenPseudo={identity.pseudo}
          />
        );
      }
      // While "leave the room" runs or just failed, the conversation and its
      // dialog stay on screen; any other closed engine gets an exit screen.
      if (isExitReason(reason) && !(isLeaveReason(reason) && snapshot.leave !== 'idle')) {
        return (
          <RoomExit
            reason={reason}
            pseudo={identity.pseudo}
            onRetry={() => {
              open(identity, false);
            }}
          />
        );
      }
    }

    if (session.joined) {
      const progress = joinProgress(snapshot, strings, (seconds) => number.format(seconds));
      if (progress !== null) {
        return (
          <JoinPanel roomId={roomId} roomCreated={roomCreated} onJoin={join} progress={progress} />
        );
      }
    }

    return (
      <ConversationScreen
        identity={identity}
        host={session.host}
        snapshot={snapshot}
        onReopen={() => {
          open(identity, false);
        }}
      />
    );
  }
}
