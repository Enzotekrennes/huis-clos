/**
 * Unit tests of the server-view reduction for the room's malicious mode: the
 * start of the impersonation is recorded in the room row, a swapped bundle
 * takes its one-time prekey out of the intruder's stock, events that change
 * no table leave the view object as it is, and a purge clears the mode.
 */
import { describe, expect, it } from 'vitest';

import { encodeBase64Url } from '../../shared/base64url.ts';
import type { ParticipantRole, ServerViewParticipant } from '../../shared/frames.ts';
import { applyServerViewEvent } from './reducer.ts';
import type { ServerViewSnapshot } from './types.ts';

const KEY = encodeBase64Url(new Uint8Array(32).fill(1));
const SIGNATURE = encodeBase64Url(new Uint8Array(64).fill(2));
const ENVELOPE_ID = '00000000-0000-4000-8000-000000000001';

/**
 * Builds a participant row.
 *
 * @param pseudo - Pseudo of the participant.
 * @param registeredAt - Registration time, Unix milliseconds.
 * @param role - Role it was registered with.
 * @returns The participant in wire form, with one-time prekeys 1 and 2.
 */
function participant(
  pseudo: string,
  registeredAt: number,
  role: ParticipantRole = 'member',
): ServerViewParticipant {
  return {
    pseudo,
    role,
    identityKey: KEY,
    signedPrekey: { id: 1, publicKey: KEY, signature: SIGNATURE },
    oneTimePrekeyCount: 2,
    oneTimePrekeyIds: [1, 2],
    registeredAt,
  };
}

/**
 * Builds the view of a room with Alice, Bob and the intruder Mallory.
 *
 * @param impersonationTarget - Target held by the room row; left out for a
 *   room row without the field.
 * @returns The view.
 */
function compromisedRoom(impersonationTarget?: string | null): ServerViewSnapshot {
  return {
    room: {
      createdAt: 1,
      lastActivityAt: 2,
      ...(impersonationTarget === undefined ? {} : { impersonationTarget }),
    },
    participants: [
      participant('alice', 10),
      participant('bob', 20),
      participant('mallory', 30, 'intruder'),
    ],
    envelopes: [],
    envelopeTotal: 0,
    envelopesTruncated: false,
  };
}

/**
 * Finds a participant of a view.
 *
 * @param snapshot - View to read.
 * @param pseudo - Pseudo to look for.
 * @returns The participant, or `undefined`.
 */
function find(snapshot: ServerViewSnapshot, pseudo: string): ServerViewParticipant | undefined {
  return snapshot.participants.find((candidate) => candidate.pseudo === pseudo);
}

describe('impersonation.started', () => {
  it.each([
    ['held no target', null],
    ['had no such field', undefined],
  ])('records the target in a room row that %s', (_label, before) => {
    const start = compromisedRoom(before);

    const { snapshot, resync } = applyServerViewEvent(start, {
      kind: 'impersonation.started',
      intruder: 'mallory',
      target: 'bob',
    });

    expect(resync).toBe(false);
    expect(snapshot.room).toEqual({ createdAt: 1, lastActivityAt: 2, impersonationTarget: 'bob' });
    expect(snapshot.participants).toBe(start.participants);
    // The input is never modified.
    expect(start).toEqual(compromisedRoom(before));
  });

  it('hands the same view back when it already holds that target', () => {
    const start = compromisedRoom('bob');

    const reduction = applyServerViewEvent(start, {
      kind: 'impersonation.started',
      intruder: 'mallory',
      target: 'bob',
    });

    expect(reduction).toEqual({ snapshot: start, resync: false });
    expect(reduction.snapshot).toBe(start);
  });

  it.each(['constructor', '__proto__', 'toString'])('records a target named %j', (target) => {
    const { snapshot } = applyServerViewEvent(compromisedRoom(null), {
      kind: 'impersonation.started',
      intruder: 'mallory',
      target,
    });

    expect(snapshot.room.impersonationTarget).toBe(target);
  });
});

describe('bundle.served with a swap', () => {
  it("takes the one-time prekey out of the intruder's stock, not the target's", () => {
    const start = compromisedRoom('bob');

    const { snapshot, resync } = applyServerViewEvent(start, {
      kind: 'bundle.served',
      requester: 'alice',
      target: 'bob',
      oneTimePrekeyId: 1,
      substitutedBy: 'mallory',
    });

    expect(resync).toBe(false);
    expect(find(snapshot, 'mallory')).toMatchObject({
      oneTimePrekeyIds: [2],
      oneTimePrekeyCount: 1,
    });
    expect(find(snapshot, 'bob')).toBe(find(start, 'bob'));
    expect(find(snapshot, 'alice')).toBe(find(start, 'alice'));
  });

  it('still takes it out of the stock of the target when nothing was swapped', () => {
    const start = compromisedRoom('bob');

    const { snapshot } = applyServerViewEvent(start, {
      kind: 'bundle.served',
      requester: 'mallory',
      target: 'bob',
      oneTimePrekeyId: 1,
    });

    expect(find(snapshot, 'bob')).toMatchObject({ oneTimePrekeyIds: [2], oneTimePrekeyCount: 1 });
    expect(find(snapshot, 'mallory')).toBe(find(start, 'mallory'));
  });

  it('asks for a fresh snapshot when the substitute or its key is not in the view', () => {
    const start = compromisedRoom('bob');

    const unknownSubstitute = applyServerViewEvent(start, {
      kind: 'bundle.served',
      requester: 'alice',
      target: 'bob',
      oneTimePrekeyId: 1,
      substitutedBy: 'eve',
    });
    const unknownKey = applyServerViewEvent(start, {
      kind: 'bundle.served',
      requester: 'alice',
      target: 'bob',
      oneTimePrekeyId: 9,
      substitutedBy: 'mallory',
    });

    expect(unknownSubstitute).toEqual({ snapshot: start, resync: true });
    expect(unknownKey).toEqual({ snapshot: start, resync: true });
  });

  it('changes nothing when the swapped bundle had no one-time prekey left', () => {
    const start = compromisedRoom('bob');

    const reduction = applyServerViewEvent(start, {
      kind: 'bundle.served',
      requester: 'alice',
      target: 'bob',
      oneTimePrekeyId: null,
      substitutedBy: 'mallory',
    });

    expect(reduction.snapshot).toBe(start);
    expect(reduction.resync).toBe(false);
  });
});

describe('events that change no table', () => {
  it.each([
    { kind: 'identity.served', requester: 'alice', target: 'bob' } as const,
    {
      kind: 'identity.served',
      requester: 'alice',
      target: 'bob',
      substitutedBy: 'mallory',
    } as const,
    { kind: 'identity.served', requester: 'alice', target: 'nobody' } as const,
    {
      kind: 'envelope.delivered',
      id: ENVELOPE_ID,
      recipient: 'mallory',
      addressedTo: 'bob',
    } as const,
  ])('hands the same view back for $kind', (event) => {
    const start = compromisedRoom('bob');

    const reduction = applyServerViewEvent(start, event);

    expect(reduction.snapshot).toBe(start);
    expect(reduction.resync).toBe(false);
  });
});

describe('room.purged', () => {
  it('clears the participants and the target of the intruder', () => {
    const { snapshot } = applyServerViewEvent(compromisedRoom('bob'), { kind: 'room.purged' });

    expect(snapshot).toEqual({
      room: { createdAt: 1, lastActivityAt: 2, impersonationTarget: null },
      participants: [],
      envelopes: [],
      envelopeTotal: 0,
      envelopesTruncated: false,
    });
  });

  it('clears the target of a room that holds nothing else', () => {
    const start: ServerViewSnapshot = { ...compromisedRoom('bob'), participants: [] };

    const { snapshot } = applyServerViewEvent(start, { kind: 'room.purged' });

    expect(snapshot).not.toBe(start);
    expect(snapshot.room.impersonationTarget).toBeNull();
  });

  it('hands the same view back when it was empty and held no target', () => {
    const start: ServerViewSnapshot = { ...compromisedRoom(null), participants: [] };

    expect(applyServerViewEvent(start, { kind: 'room.purged' }).snapshot).toBe(start);
  });
});
