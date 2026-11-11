/**
 * Unit tests of the server-view reduction: each relay event changes the view
 * the way the relay changed its tables, an event that cannot be applied
 * exactly asks for a fresh snapshot instead of guessing, and an event that
 * changes nothing hands the very same view object back. Participants named
 * like members of `Object.prototype` are reduced like any other.
 */
import { describe, expect, it } from 'vitest';

import { encodeBase64Url } from '../../shared/base64url.ts';
import type {
  ServerViewEnvelope,
  ServerViewParticipant,
  ServerViewSnapshotFrame,
} from '../../shared/frames.ts';
import { SERVER_VIEW_MAX_ENVELOPES } from '../../shared/limits.ts';
import { applyServerViewEvent, toServerViewSnapshot } from './reducer.ts';
import type { ServerViewSnapshot } from './types.ts';

const KEY = encodeBase64Url(new Uint8Array(32).fill(1));
const SIGNATURE = encodeBase64Url(new Uint8Array(64).fill(2));

/**
 * Builds a participant row.
 *
 * @param pseudo - Pseudo of the participant.
 * @param registeredAt - Registration time, Unix milliseconds.
 * @param oneTimePrekeyIds - Identifiers of its unused one-time prekeys.
 * @returns The participant in wire form.
 */
function participant(
  pseudo: string,
  registeredAt: number,
  oneTimePrekeyIds: number[] = [1, 2],
): ServerViewParticipant {
  return {
    pseudo,
    role: 'member',
    identityKey: KEY,
    signedPrekey: { id: 1, publicKey: KEY, signature: SIGNATURE },
    oneTimePrekeyCount: oneTimePrekeyIds.length,
    oneTimePrekeyIds,
    registeredAt,
  };
}

/**
 * Builds a pending envelope row with a valid UUID derived from a number.
 *
 * @param index - Number that makes the identifier unique.
 * @returns The envelope in wire form.
 */
function envelope(index: number): ServerViewEnvelope {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    sender: 'alice',
    recipient: 'bob',
    payloadBytes: 3,
    receivedAt: 100 + index,
    payloadPreview: 'AAEC',
    payloadTruncated: false,
  };
}

/**
 * Builds a view.
 *
 * @param overrides - Fields that differ from an empty room.
 * @returns The view.
 */
function view(overrides: Partial<ServerViewSnapshot> = {}): ServerViewSnapshot {
  return {
    room: { createdAt: 1, lastActivityAt: 2 },
    participants: [],
    envelopes: [],
    envelopeTotal: 0,
    envelopesTruncated: false,
    ...overrides,
  };
}

describe('toServerViewSnapshot', () => {
  it('keeps the content of the tables and drops the frame fields', () => {
    const frame: ServerViewSnapshotFrame = {
      type: 'serverview.snapshot',
      seq: 7,
      at: 99,
      ...view({ participants: [participant('alice', 10)] }),
    };

    expect(toServerViewSnapshot(frame)).toEqual(view({ participants: [participant('alice', 10)] }));
  });
});

describe('applyServerViewEvent', () => {
  it('adds a registered participant in registration order, then by pseudo', () => {
    const before = view({ participants: [participant('bob', 20)] });

    const earlier = applyServerViewEvent(before, {
      kind: 'participant.registered',
      participant: participant('zoe', 10),
    });
    const sameInstant = applyServerViewEvent(before, {
      kind: 'participant.registered',
      participant: participant('alice', 20),
    });

    expect(earlier.resync).toBe(false);
    expect(earlier.snapshot.participants.map(({ pseudo }) => pseudo)).toEqual(['zoe', 'bob']);
    expect(sameInstant.snapshot.participants.map(({ pseudo }) => pseudo)).toEqual(['alice', 'bob']);
  });

  it('replaces a participant that registers again', () => {
    const before = view({ participants: [participant('alice', 10, [1]), participant('bob', 20)] });

    const { snapshot, resync } = applyServerViewEvent(before, {
      kind: 'participant.registered',
      participant: participant('alice', 10, [7, 8, 9]),
    });

    expect(resync).toBe(false);
    expect(snapshot.participants).toEqual([
      participant('alice', 10, [7, 8, 9]),
      participant('bob', 20),
    ]);
  });

  it('appends added one-time prekeys and updates the count', () => {
    const before = view({ participants: [participant('alice', 10, [1, 2])] });

    const { snapshot, resync } = applyServerViewEvent(before, {
      kind: 'prekeys.added',
      pseudo: 'alice',
      oneTimePrekeyIds: [5, 2, 6],
    });

    expect(resync).toBe(false);
    expect(snapshot.participants[0]).toMatchObject({
      oneTimePrekeyIds: [1, 2, 5, 6],
      oneTimePrekeyCount: 4,
    });
  });

  it('removes the one-time prekey a served bundle consumed', () => {
    const before = view({
      participants: [participant('alice', 10), participant('bob', 20, [4, 5])],
    });

    const { snapshot, resync } = applyServerViewEvent(before, {
      kind: 'bundle.served',
      requester: 'alice',
      target: 'bob',
      oneTimePrekeyId: 4,
    });

    expect(resync).toBe(false);
    expect(snapshot.participants).toEqual([participant('alice', 10), participant('bob', 20, [5])]);
  });

  it('changes nothing when a bundle was served without a one-time prekey', () => {
    const before = view({ participants: [participant('bob', 20, [])] });

    const reduction = applyServerViewEvent(before, {
      kind: 'bundle.served',
      requester: 'alice',
      target: 'bob',
      oneTimePrekeyId: null,
    });

    expect(reduction.snapshot).toBe(before);
    expect(reduction.snapshot.participants).toBe(before.participants);
    expect(reduction.resync).toBe(false);
  });

  it('asks for a snapshot when an event names a participant or a key it does not hold', () => {
    const before = view({ participants: [participant('bob', 20, [4])] });

    const unknownTarget = applyServerViewEvent(before, {
      kind: 'bundle.served',
      requester: 'bob',
      target: 'carol',
      oneTimePrekeyId: 1,
    });
    const unknownKey = applyServerViewEvent(before, {
      kind: 'bundle.served',
      requester: 'alice',
      target: 'bob',
      oneTimePrekeyId: 99,
    });
    const unknownOwner = applyServerViewEvent(before, {
      kind: 'prekeys.added',
      pseudo: 'carol',
      oneTimePrekeyIds: [1],
    });

    for (const reduction of [unknownTarget, unknownKey, unknownOwner]) {
      expect(reduction.snapshot).toBe(before);
      expect(reduction.resync).toBe(true);
    }
  });

  it('adds a stored envelope and counts it', () => {
    const before = view({ envelopes: [envelope(1)], envelopeTotal: 1 });

    const { snapshot, resync } = applyServerViewEvent(before, {
      kind: 'envelope.stored',
      envelope: envelope(2),
    });

    expect(resync).toBe(false);
    expect(snapshot).toMatchObject({
      envelopes: [envelope(1), envelope(2)],
      envelopeTotal: 2,
      envelopesTruncated: false,
    });
  });

  it('ignores an envelope it already lists', () => {
    const before = view({ envelopes: [envelope(1)], envelopeTotal: 1 });

    const reduction = applyServerViewEvent(before, {
      kind: 'envelope.stored',
      envelope: envelope(1),
    });

    expect(reduction.snapshot).toBe(before);
    expect(reduction.resync).toBe(false);
  });

  it('keeps only the most recent envelopes and says the list is truncated', () => {
    const full = Array.from({ length: SERVER_VIEW_MAX_ENVELOPES }, (_, index) => envelope(index));
    const before = view({ envelopes: full, envelopeTotal: full.length });

    const { snapshot, resync } = applyServerViewEvent(before, {
      kind: 'envelope.stored',
      envelope: envelope(500),
    });

    expect(resync).toBe(false);
    expect(snapshot.envelopes).toHaveLength(SERVER_VIEW_MAX_ENVELOPES);
    expect(snapshot.envelopes[0]).toEqual(envelope(1));
    expect(snapshot.envelopes.at(-1)).toEqual(envelope(500));
    expect(snapshot.envelopeTotal).toBe(SERVER_VIEW_MAX_ENVELOPES + 1);
    expect(snapshot.envelopesTruncated).toBe(true);
  });

  it('removes an acknowledged envelope', () => {
    const before = view({ envelopes: [envelope(1), envelope(2)], envelopeTotal: 2 });

    const { snapshot, resync } = applyServerViewEvent(before, {
      kind: 'envelope.acknowledged',
      id: envelope(1).id,
      recipient: 'bob',
    });

    expect(resync).toBe(false);
    expect(snapshot).toMatchObject({
      envelopes: [envelope(2)],
      envelopeTotal: 1,
      envelopesTruncated: false,
    });
  });

  it('asks for a snapshot when an acknowledged envelope was missing from a complete list', () => {
    const before = view({ envelopes: [envelope(1)], envelopeTotal: 1 });

    const reduction = applyServerViewEvent(before, {
      kind: 'envelope.acknowledged',
      id: envelope(9).id,
      recipient: 'bob',
    });

    expect(reduction.snapshot).toBe(before);
    expect(reduction.resync).toBe(true);
  });

  it('only lowers the total when an envelope older than a truncated list is acknowledged', () => {
    const before = view({
      envelopes: [envelope(3), envelope(4)],
      envelopeTotal: 4,
      envelopesTruncated: true,
    });

    const { snapshot, resync } = applyServerViewEvent(before, {
      kind: 'envelope.acknowledged',
      id: envelope(1).id,
      recipient: 'bob',
    });

    expect(resync).toBe(false);
    expect(snapshot).toMatchObject({
      envelopes: [envelope(3), envelope(4)],
      envelopeTotal: 3,
      envelopesTruncated: true,
    });
  });

  it('asks for a snapshot when an envelope leaves a truncated list', () => {
    const before = view({
      envelopes: [envelope(3), envelope(4)],
      envelopeTotal: 3,
      envelopesTruncated: true,
    });

    const { snapshot, resync } = applyServerViewEvent(before, {
      kind: 'envelope.acknowledged',
      id: envelope(4).id,
      recipient: 'bob',
    });

    expect(resync).toBe(true);
    expect(snapshot).toMatchObject({
      envelopes: [envelope(3)],
      envelopeTotal: 2,
      envelopesTruncated: true,
    });
  });

  it('records the last activity of the room', () => {
    const { snapshot, resync } = applyServerViewEvent(view(), {
      kind: 'room.activity',
      lastActivityAt: 777,
    });

    expect(resync).toBe(false);
    expect(snapshot.room).toEqual({ createdAt: 1, lastActivityAt: 777 });
  });

  it('empties the tables when the room is purged', () => {
    const before = view({
      participants: [participant('alice', 10)],
      envelopes: [envelope(1)],
      envelopeTotal: 5,
      envelopesTruncated: true,
    });

    const { snapshot, resync } = applyServerViewEvent(before, { kind: 'room.purged' });

    expect(resync).toBe(false);
    expect(snapshot).toEqual(view());
  });

  it('leaves the view untouched for deliveries and connections, which change no table', () => {
    const before = view({ participants: [participant('alice', 10)], envelopes: [envelope(1)] });

    for (const event of [
      { kind: 'envelope.delivered', id: envelope(1).id, recipient: 'bob' },
      { kind: 'connection.opened', pseudo: 'alice', step: 'auth' },
      { kind: 'connection.closed', pseudo: 'alice' },
    ] as const) {
      const reduction = applyServerViewEvent(before, event);

      expect(reduction.snapshot).toBe(before);
      expect(reduction.resync).toBe(false);
    }
  });

  it('changes nothing when a participant registers again with the row it already holds', () => {
    const before = view({
      participants: [participant('alice', 10, [1, 2]), participant('bob', 20)],
      envelopes: [envelope(1)],
      envelopeTotal: 1,
    });

    const reduction = applyServerViewEvent(before, {
      kind: 'participant.registered',
      participant: participant('alice', 10, [1, 2]),
    });

    expect(reduction.snapshot).toBe(before);
    expect(reduction.snapshot.participants).toBe(before.participants);
    expect(reduction.resync).toBe(false);
  });

  it('replaces a participant when only a nested value or a one-time prekey differs', () => {
    const held = participant('alice', 10, [1, 2]);
    const before = view({ participants: [held] });
    const rotated = { ...held, signedPrekey: { ...held.signedPrekey, id: 2 } };
    const reordered = { ...held, oneTimePrekeyIds: [2, 1] };
    const shorter = { ...held, oneTimePrekeyIds: [1], oneTimePrekeyCount: 1 };

    for (const changed of [rotated, reordered, shorter]) {
      const { snapshot, resync } = applyServerViewEvent(before, {
        kind: 'participant.registered',
        participant: changed,
      });

      expect(resync).toBe(false);
      expect(snapshot).not.toBe(before);
      expect(snapshot.participants).toEqual([changed]);
    }
  });

  it.each<[string, number[]]>([
    ['are all held already', [2, 1]],
    ['are none', []],
  ])('changes nothing when the added one-time prekeys %s', (_label, oneTimePrekeyIds) => {
    const before = view({ participants: [participant('alice', 10, [1, 2])] });

    const reduction = applyServerViewEvent(before, {
      kind: 'prekeys.added',
      pseudo: 'alice',
      oneTimePrekeyIds,
    });

    expect(reduction.snapshot).toBe(before);
    expect(reduction.snapshot.participants).toBe(before.participants);
    expect(reduction.resync).toBe(false);
  });

  it('changes nothing when the reported activity is the one it holds', () => {
    const before = view();

    const reduction = applyServerViewEvent(before, {
      kind: 'room.activity',
      lastActivityAt: before.room.lastActivityAt,
    });

    expect(reduction.snapshot).toBe(before);
    expect(reduction.resync).toBe(false);
  });

  it('changes nothing when the purged room was already empty', () => {
    const before = view();

    const reduction = applyServerViewEvent(before, { kind: 'room.purged' });

    expect(reduction.snapshot).toBe(before);
    expect(reduction.resync).toBe(false);
  });

  it('never modifies the view it is given', () => {
    const before = view({
      participants: [participant('alice', 10)],
      envelopes: [envelope(1)],
      envelopeTotal: 1,
    });
    const copy = structuredClone(before);

    applyServerViewEvent(before, { kind: 'prekeys.added', pseudo: 'alice', oneTimePrekeyIds: [9] });
    applyServerViewEvent(before, { kind: 'envelope.stored', envelope: envelope(2) });
    applyServerViewEvent(before, {
      kind: 'envelope.acknowledged',
      id: envelope(1).id,
      recipient: 'bob',
    });
    applyServerViewEvent(before, { kind: 'room.purged' });

    expect(before).toEqual(copy);
  });
});

describe('participants named like members of Object.prototype', () => {
  /**
   * Pseudos the shared pattern accepts and every plain object also answers
   * to: a view keyed by pseudo in a plain object would find them unasked.
   */
  const INHERITED_PSEUDOS = ['constructor', '__proto__', 'toString'] as const;

  it('adds, updates and lists them like any other participant', () => {
    let current = view();
    INHERITED_PSEUDOS.forEach((pseudo, index) => {
      const reduction = applyServerViewEvent(current, {
        kind: 'participant.registered',
        participant: participant(pseudo, 10 + index, [1, 2]),
      });
      expect(reduction.resync).toBe(false);
      current = reduction.snapshot;
    });
    expect(current.participants.map(({ pseudo }) => pseudo)).toEqual([...INHERITED_PSEUDOS]);

    const added = applyServerViewEvent(current, {
      kind: 'prekeys.added',
      pseudo: '__proto__',
      oneTimePrekeyIds: [3],
    });
    const served = applyServerViewEvent(added.snapshot, {
      kind: 'bundle.served',
      requester: 'toString',
      target: 'constructor',
      oneTimePrekeyId: 1,
    });

    expect([added.resync, served.resync]).toEqual([false, false]);
    expect(served.snapshot.participants).toEqual([
      participant('constructor', 10, [2]),
      participant('__proto__', 11, [1, 2, 3]),
      participant('toString', 12, [1, 2]),
    ]);
  });

  it.each([...INHERITED_PSEUDOS, 'hasOwnProperty', 'valueOf'])(
    'does not find %j in a view that does not hold it',
    (pseudo) => {
      const before = view({ participants: [participant('alice', 10)] });

      const served = applyServerViewEvent(before, {
        kind: 'bundle.served',
        requester: 'alice',
        target: pseudo,
        oneTimePrekeyId: 1,
      });
      const added = applyServerViewEvent(before, {
        kind: 'prekeys.added',
        pseudo,
        oneTimePrekeyIds: [9],
      });

      for (const reduction of [served, added]) {
        expect(reduction.snapshot).toBe(before);
        expect(reduction.resync).toBe(true);
      }
    },
  );

  it('hands the same view back when one of them registers again with the same row', () => {
    const before = view({
      participants: INHERITED_PSEUDOS.map((pseudo, index) => participant(pseudo, 10 + index)),
    });

    for (const [index, pseudo] of INHERITED_PSEUDOS.entries()) {
      const reduction = applyServerViewEvent(before, {
        kind: 'participant.registered',
        participant: participant(pseudo, 10 + index),
      });

      expect(reduction.snapshot).toBe(before);
      expect(reduction.resync).toBe(false);
    }
  });

  it('stores and removes the envelopes they exchange', () => {
    const letter = { ...envelope(1), sender: '__proto__', recipient: 'toString' };

    const stored = applyServerViewEvent(view(), { kind: 'envelope.stored', envelope: letter });
    const acknowledged = applyServerViewEvent(stored.snapshot, {
      kind: 'envelope.acknowledged',
      id: letter.id,
      recipient: 'toString',
    });

    expect([stored.resync, acknowledged.resync]).toEqual([false, false]);
    expect(stored.snapshot).toMatchObject({ envelopes: [letter], envelopeTotal: 1 });
    expect(acknowledged.snapshot).toMatchObject({ envelopes: [], envelopeTotal: 0 });
  });
});
