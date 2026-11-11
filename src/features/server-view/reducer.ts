/**
 * Pure reduction of the server view: applies one relay event to the last
 * known content of the relay's tables.
 *
 * Exposes `toServerViewSnapshot` and `applyServerViewEvent`. The rules mirror
 * what the relay does to its tables for each event, so a snapshot followed by
 * its events equals the snapshot the relay would send next. When an event
 * cannot be applied exactly, the reduction says so instead of guessing. When
 * an event changes nothing, the reduction hands back the very object it was
 * given, so a caller can tell by reference that the view is the same.
 */
import type {
  ServerViewEnvelope,
  ServerViewEvent,
  ServerViewParticipant,
  ServerViewSnapshotFrame,
} from '../../shared/frames.ts';
import { SERVER_VIEW_MAX_ENVELOPES } from '../../shared/limits.ts';
import type { ServerViewSnapshot } from './types.ts';

/** Result of applying one event. */
export interface ServerViewReduction {
  /**
   * The view after the event. When the event changes nothing in the view,
   * this is the very object that was passed in, not a copy.
   */
  snapshot: ServerViewSnapshot;
  /**
   * `true` when the result may differ from the relay's tables and a fresh
   * snapshot is needed: the event names a row the view does not hold, or an
   * envelope left a truncated list (the relay then lists an older envelope
   * the view never received).
   */
  resync: boolean;
}

/**
 * Extracts the content of the tables from a snapshot frame.
 *
 * @param frame - `serverview.snapshot` frame.
 * @returns The frame without its type, sequence number and timestamp.
 */
export function toServerViewSnapshot(frame: ServerViewSnapshotFrame): ServerViewSnapshot {
  return {
    room: frame.room,
    participants: frame.participants,
    envelopes: frame.envelopes,
    envelopeTotal: frame.envelopeTotal,
    envelopesTruncated: frame.envelopesTruncated,
  };
}

/**
 * Builds the reduction of an event that leaves the view as it is.
 *
 * @param snapshot - View the event was applied to.
 * @returns That same object, with no request for a fresh snapshot.
 */
function unchanged(snapshot: ServerViewSnapshot): ServerViewReduction {
  return { snapshot, resync: false };
}

/**
 * Tells whether two values taken from frames hold the same data, at any
 * depth. Every field is compared, so a field added to a frame schema later
 * is covered without touching this function.
 *
 * @param first - A JSON value: primitive, array or plain object.
 * @param second - Another JSON value.
 * @returns `true` when both are the same primitive, or arrays or objects
 *   with the same keys holding the same data.
 */
function holdsSameData(first: unknown, second: unknown): boolean {
  if (first === second) {
    return true;
  }
  if (
    typeof first !== 'object' ||
    typeof second !== 'object' ||
    first === null ||
    second === null ||
    Array.isArray(first) !== Array.isArray(second)
  ) {
    return false;
  }
  const firstEntries: [string, unknown][] = Object.entries(first);
  const secondValues = new Map<string, unknown>(Object.entries(second));
  return (
    firstEntries.length === secondValues.size &&
    firstEntries.every(
      ([key, value]) => secondValues.has(key) && holdsSameData(value, secondValues.get(key)),
    )
  );
}

/**
 * Orders participants like the relay's snapshot: oldest registration first,
 * then by pseudo in code-unit order.
 *
 * @param first - One participant.
 * @param second - Another participant.
 * @returns A negative number when `first` comes first, positive otherwise.
 */
function compareParticipants(first: ServerViewParticipant, second: ServerViewParticipant): number {
  if (first.registeredAt !== second.registeredAt) {
    return first.registeredAt - second.registeredAt;
  }
  return first.pseudo < second.pseudo ? -1 : 1;
}

/**
 * Adds a registered participant to the view, or replaces the row it holds
 * for that pseudo.
 *
 * @param snapshot - Current view.
 * @param registered - Row the relay stored, with its stock of one-time
 *   prekeys.
 * @returns The new view, in the relay's order; the view it was given when
 *   it already holds exactly that row.
 */
function registerParticipant(
  snapshot: ServerViewSnapshot,
  registered: ServerViewParticipant,
): ServerViewReduction {
  const held = snapshot.participants.find(
    (participant) => participant.pseudo === registered.pseudo,
  );
  if (held !== undefined && holdsSameData(held, registered)) {
    return unchanged(snapshot);
  }
  return {
    snapshot: {
      ...snapshot,
      participants: [
        ...snapshot.participants.filter((participant) => participant.pseudo !== registered.pseudo),
        registered,
      ].sort(compareParticipants),
    },
    resync: false,
  };
}

/**
 * Replaces one participant of the view.
 *
 * @param snapshot - Current view.
 * @param pseudo - Participant to change.
 * @param change - Builds the new participant. Returns the participant it was
 *   given when the event changes nothing, or `null` when the event does not
 *   fit what the view holds.
 * @returns The new view; the view it was given when `change` returned its
 *   argument; a request to resynchronise, with the view it was given, when
 *   the participant is unknown or `change` returned `null`.
 */
function changeParticipant(
  snapshot: ServerViewSnapshot,
  pseudo: string,
  change: (participant: ServerViewParticipant) => ServerViewParticipant | null,
): ServerViewReduction {
  const current = snapshot.participants.find((participant) => participant.pseudo === pseudo);
  const changed = current === undefined ? null : change(current);
  if (changed === null) {
    return { snapshot, resync: true };
  }
  if (changed === current) {
    return unchanged(snapshot);
  }
  return {
    snapshot: {
      ...snapshot,
      participants: snapshot.participants.map((participant) =>
        participant === current ? changed : participant,
      ),
    },
    resync: false,
  };
}

/**
 * Adds a stored envelope to the view, keeping only the most recent ones.
 *
 * @param snapshot - Current view.
 * @param envelope - Envelope the relay just stored.
 * @returns The new view; unchanged when the envelope is already listed.
 */
function storeEnvelope(
  snapshot: ServerViewSnapshot,
  envelope: ServerViewEnvelope,
): ServerViewReduction {
  if (snapshot.envelopes.some((listed) => listed.id === envelope.id)) {
    return unchanged(snapshot);
  }
  const envelopes = [...snapshot.envelopes, envelope].slice(-SERVER_VIEW_MAX_ENVELOPES);
  const envelopeTotal = snapshot.envelopeTotal + 1;
  return {
    snapshot: {
      ...snapshot,
      envelopes,
      envelopeTotal,
      envelopesTruncated: envelopeTotal > envelopes.length,
    },
    resync: false,
  };
}

/**
 * Removes an acknowledged envelope from the view.
 *
 * @param snapshot - Current view.
 * @param id - Identifier of the envelope the relay deleted.
 * @returns The new view. Asks to resynchronise when the envelope left a
 *   truncated list, or, with the view it was given, when the envelope was
 *   not listed although the list was complete.
 */
function removeEnvelope(snapshot: ServerViewSnapshot, id: string): ServerViewReduction {
  const envelopes = snapshot.envelopes.filter((listed) => listed.id !== id);
  const wasListed = envelopes.length < snapshot.envelopes.length;
  if (!wasListed && !snapshot.envelopesTruncated) {
    return { snapshot, resync: true };
  }
  const envelopeTotal = Math.max(snapshot.envelopeTotal - 1, envelopes.length);
  return {
    snapshot: {
      ...snapshot,
      envelopes,
      envelopeTotal,
      envelopesTruncated: envelopeTotal > envelopes.length,
    },
    // An unlisted envelope was older than every listed one: the list of the
    // most recent ones is unchanged. A listed one makes room for an older
    // envelope only the relay knows.
    resync: wasListed && snapshot.envelopesTruncated,
  };
}

/**
 * Records the room's last activity in the view.
 *
 * @param snapshot - Current view.
 * @param lastActivityAt - Value the relay wrote, in Unix milliseconds.
 * @returns The new view; the view it was given when it already holds that
 *   value.
 */
function recordActivity(snapshot: ServerViewSnapshot, lastActivityAt: number): ServerViewReduction {
  if (snapshot.room.lastActivityAt === lastActivityAt) {
    return unchanged(snapshot);
  }
  return {
    snapshot: { ...snapshot, room: { ...snapshot.room, lastActivityAt } },
    resync: false,
  };
}

/**
 * Records the target of the room's intruder in the view.
 *
 * @param snapshot - Current view.
 * @param target - Pseudo the relay wrote in the room row.
 * @returns The new view; the view it was given when it already holds that
 *   target.
 */
function startImpersonation(snapshot: ServerViewSnapshot, target: string): ServerViewReduction {
  if (snapshot.room.impersonationTarget === target) {
    return unchanged(snapshot);
  }
  return {
    snapshot: { ...snapshot, room: { ...snapshot.room, impersonationTarget: target } },
    resync: false,
  };
}

/**
 * Empties the tables of the view after the relay purged the room.
 *
 * @param snapshot - Current view.
 * @returns The view without participants, envelopes or intruder's target;
 *   the view it was given when it was already empty.
 */
function purgeRoom(snapshot: ServerViewSnapshot): ServerViewReduction {
  const hadIntruder = typeof snapshot.room.impersonationTarget === 'string';
  if (
    snapshot.participants.length === 0 &&
    snapshot.envelopes.length === 0 &&
    snapshot.envelopeTotal === 0 &&
    !snapshot.envelopesTruncated &&
    !hadIntruder
  ) {
    return unchanged(snapshot);
  }
  return {
    snapshot: {
      ...snapshot,
      // Left as it was in a view that never held a target: a room row
      // without the field stays without it.
      ...(hadIntruder ? { room: { ...snapshot.room, impersonationTarget: null } } : {}),
      participants: [],
      envelopes: [],
      envelopeTotal: 0,
      envelopesTruncated: false,
    },
    resync: false,
  };
}

/**
 * Applies one relay event to the view. Pure: the input is never modified.
 *
 * Deliveries, served identity keys and connection events change no table and
 * leave the view as it is; they only matter to the journal. A served bundle
 * takes its one-time prekey out of the stock of the participant whose bundle
 * was really served: the intruder's when the event reports a swap.
 *
 * @param snapshot - View before the event.
 * @param event - What the relay did, from a `serverview.event` frame whose
 *   sequence number directly follows the one the view is at.
 * @returns The view after the event and whether a fresh snapshot is needed.
 *   Whenever the event changes nothing in the view (it reports what the view
 *   already holds, changes no table, or cannot be applied), `snapshot` is
 *   the object that was passed in.
 */
export function applyServerViewEvent(
  snapshot: ServerViewSnapshot,
  event: ServerViewEvent,
): ServerViewReduction {
  switch (event.kind) {
    case 'participant.registered':
      return registerParticipant(snapshot, event.participant);
    case 'prekeys.added':
      return changeParticipant(snapshot, event.pseudo, (participant) => {
        const added = event.oneTimePrekeyIds.filter(
          (id) => !participant.oneTimePrekeyIds.includes(id),
        );
        if (added.length === 0) {
          return participant;
        }
        const oneTimePrekeyIds = [...participant.oneTimePrekeyIds, ...added];
        return { ...participant, oneTimePrekeyIds, oneTimePrekeyCount: oneTimePrekeyIds.length };
      });
    case 'bundle.served':
      return changeParticipant(snapshot, event.substitutedBy ?? event.target, (participant) => {
        if (event.oneTimePrekeyId === null) {
          return participant;
        }
        if (!participant.oneTimePrekeyIds.includes(event.oneTimePrekeyId)) {
          return null;
        }
        const oneTimePrekeyIds = participant.oneTimePrekeyIds.filter(
          (id) => id !== event.oneTimePrekeyId,
        );
        return { ...participant, oneTimePrekeyIds, oneTimePrekeyCount: oneTimePrekeyIds.length };
      });
    case 'envelope.stored':
      return storeEnvelope(snapshot, event.envelope);
    case 'envelope.acknowledged':
      return removeEnvelope(snapshot, event.id);
    case 'room.activity':
      return recordActivity(snapshot, event.lastActivityAt);
    case 'impersonation.started':
      return startImpersonation(snapshot, event.target);
    case 'room.purged':
      return purgeRoom(snapshot);
    case 'identity.served':
    case 'envelope.delivered':
    case 'connection.opened':
    case 'connection.closed':
      return unchanged(snapshot);
  }
}
