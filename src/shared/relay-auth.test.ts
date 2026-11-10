/**
 * Unit tests of the byte strings signed towards the relay.
 */
import { describe, expect, it } from 'vitest';

import { PUBLIC_KEY_BYTES } from './limits.ts';
import { encodeChallengeMessage, encodeSignedPrekeyMessage } from './relay-auth.ts';

const ROOM_ID = 'AAAAAAAAAAAAAAAAAAAAAA';
const NONCE = new Uint8Array(32).fill(7);

describe('encodeChallengeMessage', () => {
  it('prefixes the nonce with the domain, the room and the pseudo', () => {
    const message = encodeChallengeMessage(ROOM_ID, 'alice', NONCE);
    const prefix = `huis-clos/relay-auth/v1\n${ROOM_ID}\nalice\n`;

    expect(new TextDecoder().decode(message.slice(0, prefix.length))).toBe(prefix);
    expect(message.slice(prefix.length)).toEqual(NONCE);
  });

  it('differs when the room, the pseudo or the nonce differs', () => {
    const reference = encodeChallengeMessage(ROOM_ID, 'alice', NONCE);

    expect(encodeChallengeMessage('BBBBBBBBBBBBBBBBBBBBBB', 'alice', NONCE)).not.toEqual(reference);
    expect(encodeChallengeMessage(ROOM_ID, 'bob', NONCE)).not.toEqual(reference);
    expect(encodeChallengeMessage(ROOM_ID, 'alice', new Uint8Array(32))).not.toEqual(reference);
  });

  it('can never be mistaken for a signed prekey message', () => {
    // A relay-chosen nonce must not let the relay obtain a prekey signature.
    const prekeyLike = encodeSignedPrekeyMessage(NONCE);

    expect(prekeyLike).toHaveLength(PUBLIC_KEY_BYTES);
    expect(encodeChallengeMessage(ROOM_ID, 'a', NONCE).length).toBeGreaterThan(PUBLIC_KEY_BYTES);
  });
});
