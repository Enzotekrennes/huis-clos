/**
 * Unit tests of the room view helpers: the pseudo format, the choice of the
 * correspondent and the byte size of a message.
 */
import { describe, expect, it } from 'vitest';

import { isDisplayableTime, messageByteLength, selectPeer, validatePseudo } from './room-view.ts';
import { engineState, message, participant } from './test-support.ts';

/** Identity used by the snapshots. */
const IDENTITY = { roomId: 'IeICPRuCyUkmLY-SatAD_Q', pseudo: 'Alice' };

describe('validatePseudo', () => {
  it.each(['Alice', 'bob_2', 'Mallory-the-3rd', 'x', 'a'.repeat(24)])('accepts %j', (pseudo) => {
    expect(validatePseudo(pseudo)).toBeNull();
  });

  it('reports an empty pseudo', () => {
    expect(validatePseudo('')).toBe('empty');
  });

  it('reports a pseudo longer than the format allows', () => {
    expect(validatePseudo('a'.repeat(25))).toBe('tooLong');
  });

  it.each(['Éve', 'Bob Marley', 'alice/bob', 'émile'])('refuses %j', (pseudo) => {
    expect(validatePseudo(pseudo)).toBe('invalid');
  });
});

/**
 * A conversation with some messages, for the snapshots.
 *
 * @param peer - Correspondent.
 * @param timestamps - Timestamps of its messages, oldest first.
 * @returns The conversation state.
 */
function conversation(peer: string, timestamps: number[]) {
  return {
    peer,
    hasSession: true,
    sessionRole: 'responder' as const,
    peerIdentityKey: null,
    verification: 'unverified' as const,
    identityKeyChanged: false,
    messages: timestamps.map((timestamp, index) =>
      message({ id: `${peer}-${String(index)}`, peer, timestamp }),
    ),
  };
}

describe('selectPeer', () => {
  it('is null while nobody else is in the room', () => {
    const state = engineState(IDENTITY, { participants: [participant('Alice', true, true)] });
    expect(selectPeer(state, null, new Map())).toBeNull();
  });

  it('keeps the correspondent shown in this tab while they are in the room', () => {
    const state = engineState(IDENTITY, {
      participants: [
        participant('Alice', true, true),
        participant('Bob', false),
        participant('Bob2', true),
      ],
      conversations: { Bob2: conversation('Bob2', [10]) },
    });
    expect(selectPeer(state, 'Bob', new Map([['Bob2', 5]]))).toEqual({
      pseudo: 'Bob',
      online: false,
    });
    expect(selectPeer(state, 'Gone', new Map([['Bob2', 5]]))).toEqual({
      pseudo: 'Bob2',
      online: true,
    });
  });

  it('otherwise shows the conversation with the most recent live message', () => {
    const state = engineState(IDENTITY, {
      participants: [
        participant('Alice', true, true),
        participant('Bob', false),
        participant('Bob2', true),
      ],
      conversations: { Bob: conversation('Bob', [50]), Bob2: conversation('Bob2', [10]) },
    });
    // Arrival order beats timestamps, which the sender chooses.
    expect(
      selectPeer(
        state,
        null,
        new Map([
          ['Bob', 1],
          ['Bob2', 2],
        ]),
      )?.pseudo,
    ).toBe('Bob2');
    // Without live messages, the restored history decides by timestamp.
    expect(selectPeer(state, null, new Map())?.pseudo).toBe('Bob');
  });

  it('otherwise prefers a participant online, then the first one', () => {
    const online = engineState(IDENTITY, {
      participants: [
        participant('Alice', true, true),
        participant('Bob', false),
        participant('Bob2', true),
      ],
    });
    expect(selectPeer(online, null, new Map())).toEqual({ pseudo: 'Bob2', online: true });
    const offline = engineState(IDENTITY, {
      participants: [
        participant('Alice', true, true),
        participant('Bob', false),
        participant('Bob2', false),
      ],
    });
    expect(selectPeer(offline, null, new Map())).toEqual({ pseudo: 'Bob', online: false });
  });

  it('falls back to a restored conversation before the relay answers', () => {
    const state = engineState(IDENTITY, { conversations: { Bob: conversation('Bob', []) } });
    expect(selectPeer(state, null, new Map())).toEqual({ pseudo: 'Bob', online: false });
  });
});

describe('isDisplayableTime', () => {
  it('accepts ordinary timestamps and refuses what a Date cannot hold', () => {
    expect(isDisplayableTime(Date.UTC(2026, 10, 11))).toBe(true);
    expect(isDisplayableTime(8.64e15)).toBe(true);
    expect(isDisplayableTime(8.7e15)).toBe(false);
    expect(isDisplayableTime(Number.MAX_SAFE_INTEGER)).toBe(false);
  });
});

describe('messageByteLength', () => {
  it('counts UTF-8 bytes, not characters', () => {
    expect(messageByteLength('abc')).toBe(3);
    expect(messageByteLength('é')).toBe(2);
    expect(messageByteLength('🔒')).toBe(4);
  });
});
