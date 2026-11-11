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
 * - intruder role refused by the relay (unknown target, room that already
 *   has an intruder, pseudo registered with another role) → the form again,
 *   with the relay's reason, the identity and the target forgotten. The
 *   intruder's pseudo refused as taken counts as "the room already has its
 *   intruder": that pseudo is fixed and kept for the role (see `JoinPanel`),
 *   so only an earlier intruder can hold it, and "choose another pseudo"
 *   could not be followed;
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
import { useStrings } from '../strings.ts';
import { OutageBanner } from './ConnectionStatus.tsx';
import { ConversationScreen } from './ConversationScreen.tsx';
import {
  EngineHost,
  defaultEngineFactory,
  useEngineHost,
  type EngineFactory,
  type EngineSnapshot,
} from './engine-host.ts';
import { clearIntruderTarget, readIntruderTarget, storeIntruderTarget } from './intruder-target.ts';
import { JoinPanel, isIntruderRefusal, type IntruderRefusal } from './JoinPanel.tsx';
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
  /** Participant this tab impersonates as the intruder; `null` for a member. */
  readonly intruderTarget: string | null;
}

/**
 * Builds the session of an identity.
 *
 * @param identity - Room and pseudo.
 * @param factory - Builds the engine.
 * @param joined - Whether it comes from the entry form.
 * @param intruderTarget - Participant impersonated, for the intruder role.
 * @returns The session, whose engine starts once the screen mounts.
 */
function createSession(
  identity: TabIdentity,
  factory: EngineFactory,
  joined: boolean,
  intruderTarget: string | null,
): RoomSession {
  const options = intruderTarget === null ? {} : { intruder: { target: intruderTarget } };
  return { host: new EngineHost(identity, factory, options), joined, intruderTarget };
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
 * @returns The sentence, or `null` once online or closed.
 */
function joinProgress(snapshot: EngineSnapshot, strings: AppStrings): string | null {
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
      // The outage itself (countdown, pause, quota) is told by the banner
      // under the form; the progress line only says what the form waits for.
      return strings.join.progress.waiting;
    case 'online':
    case 'closed':
      return null;
  }
}

/**
 * The intruder refusal a closed engine stands for, if any.
 *
 * @param reason - Close reason of the engine.
 * @param intruderTarget - Target the tab declared; `null` for a member.
 * @returns The relay's refusal code; `INTRUDER_ALREADY_PRESENT` for the
 *   intruder's pseudo refused as taken; `null` for anything else.
 */
function intruderRefusalOf(
  reason: EngineCloseReason,
  intruderTarget: string | null,
): IntruderRefusal | null {
  if (reason.kind === 'rejected' && isIntruderRefusal(reason.code)) {
    return reason.code;
  }
  if (reason.kind === 'pseudo-taken' && intruderTarget !== null) {
    return 'INTRUDER_ALREADY_PRESENT';
  }
  return null;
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
  const [session, setSession] = useState<RoomSession | null>(() => {
    const storage = tabStorage ?? browserTabStorage();
    const stored = readTabIdentity(storage);
    return stored?.roomId === roomId
      ? createSession(stored, engineFactory, false, readIntruderTarget(storage, stored))
      : null;
  });
  const snapshot = useEngineHost(session?.host ?? null);
  const connection = snapshot.state?.connection;
  const refusal: IntruderRefusal | null =
    connection?.status === 'closed'
      ? intruderRefusalOf(connection.reason, session?.intruderTarget ?? null)
      : null;
  const pseudoTaken =
    connection?.status === 'closed' &&
    connection.reason.kind === 'pseudo-taken' &&
    refusal === null;
  const refused = pseudoTaken || refusal !== null;

  // A pseudo refused to this tab (taken, or held by another tab of the
  // browser, as in a duplicated tab whose identity was copied; or an intruder
  // declaration the relay refused) must not be retried on every load: forget
  // it, the form explains the refusal.
  useEffect(() => {
    if (refused) {
      const storage = tabStorage ?? browserTabStorage();
      clearTabIdentity(storage);
      clearIntruderTarget(storage);
    }
  }, [refused, tabStorage]);

  /**
   * Starts a new engine for an identity.
   *
   * @param identity - Room and pseudo.
   * @param joined - Whether it comes from the entry form.
   * @param intruderTarget - Participant impersonated, for the intruder role.
   */
  function open(identity: TabIdentity, joined: boolean, intruderTarget: string | null): void {
    setSession(createSession(identity, engineFactory, joined, intruderTarget));
  }

  const join = (pseudo: string, intruderTarget: string | null) => {
    const identity = { roomId, pseudo };
    const storage = tabStorage ?? browserTabStorage();
    if (intruderTarget === null) {
      clearIntruderTarget(storage);
    } else {
      storeIntruderTarget(storage, identity, intruderTarget);
    }
    open(identity, true, intruderTarget);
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
      if (pseudoTaken) {
        return (
          <JoinPanel
            roomId={roomId}
            roomCreated={roomCreated}
            onJoin={join}
            takenPseudo={identity.pseudo}
          />
        );
      }
      if (refusal !== null) {
        return (
          <JoinPanel
            roomId={roomId}
            roomCreated={roomCreated}
            onJoin={join}
            refusal={{
              code: refusal,
              pseudo: identity.pseudo,
              target: session.intruderTarget,
            }}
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
              open(identity, false, session.intruderTarget);
            }}
          />
        );
      }
    }

    if (session.joined) {
      const progress = joinProgress(snapshot, strings);
      if (progress !== null) {
        return (
          <JoinPanel
            roomId={roomId}
            roomCreated={roomCreated}
            onJoin={join}
            progress={progress}
            outage={
              connection?.status === 'reconnecting' ? (
                <OutageBanner connection={connection} onRetry={session.host.reconnectNow} />
              ) : null
            }
          />
        );
      }
    }

    return (
      <ConversationScreen
        identity={identity}
        host={session.host}
        snapshot={snapshot}
        intruderTarget={session.intruderTarget}
        onReopen={() => {
          open(identity, false, session.intruderTarget);
        }}
      />
    );
  }
}
