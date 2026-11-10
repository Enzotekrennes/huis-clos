/**
 * Unit tests of the frame schemas: every frame type is accepted in its valid
 * form and rejected when a field is missing, malformed or unexpected.
 */
import { describe, expect, it } from 'vitest';

import { encodeBase64Url } from './base64url.ts';
import {
  type ClientFrame,
  clientFrameSchema,
  pseudoSchema,
  type RelayFrame,
  relayFrameSchema,
  roomIdSchema,
} from './frames.ts';
import { MAX_FRAME_BYTES, MAX_ONE_TIME_PREKEYS_PER_FRAME, MAX_PREKEY_ID } from './limits.ts';

const KEY = encodeBase64Url(new Uint8Array(32).fill(1));
const SIGNATURE = encodeBase64Url(new Uint8Array(64).fill(2));
const ENVELOPE_ID = '3f2b8c1e-5d4a-4b6f-9e7a-1c2d3e4f5a6b';

const REGISTER: ClientFrame = {
  type: 'register',
  pseudo: 'alice',
  identityKey: KEY,
  signedPrekey: { id: 1, publicKey: KEY, signature: SIGNATURE },
  oneTimePrekeys: [{ id: 1, publicKey: KEY }],
  challengeSignature: SIGNATURE,
};

const CLIENT_FRAMES: ClientFrame[] = [
  { type: 'hello', pseudo: 'alice' },
  REGISTER,
  { type: 'auth', pseudo: 'alice', challengeSignature: SIGNATURE },
  { type: 'prekeys.add', oneTimePrekeys: [{ id: 2, publicKey: KEY }] },
  { type: 'bundle.request', pseudo: 'bob' },
  { type: 'envelope.send', recipient: 'bob', payload: 'AAEC', clientId: 'msg-1' },
  { type: 'envelope.ack', id: ENVELOPE_ID },
];

const RELAY_FRAMES: RelayFrame[] = [
  { type: 'challenge', nonce: KEY },
  { type: 'hello.ack', pseudo: 'alice', registered: false },
  { type: 'registered', pseudo: 'alice', oneTimePrekeyCount: 1 },
  { type: 'authenticated', pseudo: 'alice', oneTimePrekeyCount: 0 },
  { type: 'prekeys.added', oneTimePrekeyCount: 3 },
  { type: 'presence', participants: [{ pseudo: 'alice', online: true }] },
  { type: 'bundle.response', pseudo: 'bob', bundle: null },
  {
    type: 'bundle.response',
    pseudo: 'bob',
    bundle: {
      identityKey: KEY,
      signedPrekey: { id: 1, publicKey: KEY, signature: SIGNATURE },
      oneTimePrekey: null,
    },
  },
  { type: 'envelope.deliver', id: ENVELOPE_ID, sender: 'alice', payload: 'AAEC', receivedAt: 1 },
  { type: 'envelope.accepted', id: ENVELOPE_ID, clientId: 'msg-1', duplicate: false },
  { type: 'error', code: 'ROOM_FULL', message: 'Full.' },
  { type: 'error', code: 'QUEUE_FULL', message: 'Full.', clientId: 'msg-1' },
];

describe('clientFrameSchema', () => {
  it.each(CLIENT_FRAMES)('accepts a valid "$type" frame', (frame) => {
    expect(clientFrameSchema.parse(frame)).toEqual(frame);
  });

  it('rejects an unknown frame type', () => {
    expect(clientFrameSchema.safeParse({ type: 'server.dump' }).success).toBe(false);
  });

  it('rejects a frame without a type, and non-object values', () => {
    expect(clientFrameSchema.safeParse({ pseudo: 'alice' }).success).toBe(false);
    expect(clientFrameSchema.safeParse('hello').success).toBe(false);
    expect(clientFrameSchema.safeParse(null).success).toBe(false);
  });

  it('rejects an unexpected field', () => {
    const frame = { type: 'hello', pseudo: 'alice', role: 'intruder' };

    expect(clientFrameSchema.safeParse(frame).success).toBe(false);
  });

  it.each(['', 'a'.repeat(25), 'al ice', 'alice\n', 'élise', 'a.b'])(
    'rejects the pseudo %j',
    (pseudo) => {
      expect(pseudoSchema.safeParse(pseudo).success).toBe(false);
    },
  );

  it.each(['a', 'Alice_01', 'a-b', 'a'.repeat(24)])('accepts the pseudo %j', (pseudo) => {
    expect(pseudoSchema.safeParse(pseudo).success).toBe(true);
  });

  it('rejects a key that is not 32 bytes of canonical base64url', () => {
    const invalidKeys = [
      encodeBase64Url(new Uint8Array(31)),
      encodeBase64Url(new Uint8Array(33)),
      `${KEY.slice(0, -1)}+`,
      `${KEY}=`,
      // Same length, non-zero trailing bits: not canonical.
      `${KEY.slice(0, -1)}F`,
    ];

    for (const identityKey of invalidKeys) {
      expect(clientFrameSchema.safeParse({ ...REGISTER, identityKey }).success).toBe(false);
    }
  });

  it('rejects a signature that is not 64 bytes', () => {
    const frame = { ...REGISTER, challengeSignature: KEY };

    expect(clientFrameSchema.safeParse(frame).success).toBe(false);
  });

  it('rejects prekey identifiers outside unsigned 32-bit integers', () => {
    for (const id of [-1, 1.5, MAX_PREKEY_ID + 1, '1']) {
      const frame = { ...REGISTER, oneTimePrekeys: [{ id, publicKey: KEY }] };

      expect(clientFrameSchema.safeParse(frame).success).toBe(false);
    }
  });

  it('accepts a registration without one-time prekeys but bounds the batch', () => {
    const tooMany = Array.from({ length: MAX_ONE_TIME_PREKEYS_PER_FRAME + 1 }, (_, id) => ({
      id,
      publicKey: KEY,
    }));

    expect(clientFrameSchema.safeParse({ ...REGISTER, oneTimePrekeys: [] }).success).toBe(true);
    expect(clientFrameSchema.safeParse({ ...REGISTER, oneTimePrekeys: tooMany }).success).toBe(
      false,
    );
  });

  it('rejects an empty replenishment batch', () => {
    expect(clientFrameSchema.safeParse({ type: 'prekeys.add', oneTimePrekeys: [] }).success).toBe(
      false,
    );
  });

  it('rejects an empty, non-base64url or oversized payload', () => {
    const send = { type: 'envelope.send', recipient: 'bob', clientId: 'msg-1' };

    for (const payload of ['', 'not base64!', 'A'.repeat(MAX_FRAME_BYTES + 1)]) {
      expect(clientFrameSchema.safeParse({ ...send, payload }).success).toBe(false);
    }
  });

  it('rejects a malformed client identifier or envelope identifier', () => {
    const send = { type: 'envelope.send', recipient: 'bob', payload: 'AAEC' };

    expect(clientFrameSchema.safeParse({ ...send, clientId: '' }).success).toBe(false);
    expect(clientFrameSchema.safeParse({ ...send, clientId: 'a'.repeat(65) }).success).toBe(false);
    expect(clientFrameSchema.safeParse({ type: 'envelope.ack', id: '42' }).success).toBe(false);
  });
});

describe('relayFrameSchema', () => {
  it.each(RELAY_FRAMES)('accepts a valid "$type" frame', (frame) => {
    expect(relayFrameSchema.parse(frame)).toEqual(frame);
  });

  it('rejects an unknown error code', () => {
    const frame = { type: 'error', code: 'SOMETHING_ELSE', message: 'x' };

    expect(relayFrameSchema.safeParse(frame).success).toBe(false);
  });

  it('rejects a challenge whose nonce is not 32 bytes', () => {
    const frame = { type: 'challenge', nonce: encodeBase64Url(new Uint8Array(16)) };

    expect(relayFrameSchema.safeParse(frame).success).toBe(false);
  });

  it('tolerates an unknown field, so the relay can grow', () => {
    const frame = { type: 'hello.ack', pseudo: 'alice', registered: true, role: 'member' };

    expect(relayFrameSchema.safeParse(frame).success).toBe(true);
  });
});

describe('roomIdSchema', () => {
  it('accepts 16 random bytes in base64url', () => {
    expect(roomIdSchema.safeParse(encodeBase64Url(new Uint8Array(16).fill(9))).success).toBe(true);
  });

  it.each(['', 'short', 'A'.repeat(21), 'A'.repeat(23), `${'A'.repeat(21)}/`])(
    'rejects %j',
    (roomId) => {
      expect(roomIdSchema.safeParse(roomId).success).toBe(false);
    },
  );
});
