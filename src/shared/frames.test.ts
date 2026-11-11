/**
 * Unit tests of the frame schemas: every frame type is accepted in its valid
 * form and rejected when a field is missing, malformed or unexpected.
 *
 * The last part covers the names every plain object inherits (`constructor`,
 * `__proto__`, `toString`…): the patterns accept them as pseudos and client
 * identifiers on purpose, and the schemas treat them like any other name.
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
  type ServerViewEnvelope,
  type ServerViewEvent,
  type ServerViewParticipant,
  type ServerViewSnapshotFrame,
} from './frames.ts';
import {
  MAX_FRAME_BYTES,
  MAX_ONE_TIME_PREKEYS_PER_FRAME,
  MAX_PREKEY_ID,
  SERVER_VIEW_MAX_ENVELOPES,
  SERVER_VIEW_PAYLOAD_PREVIEW_CHARS,
} from './limits.ts';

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
  { type: 'serverview.subscribe' },
  { type: 'serverview.unsubscribe' },
];

const VIEW_PARTICIPANT: ServerViewParticipant = {
  pseudo: 'alice',
  role: 'member',
  identityKey: KEY,
  signedPrekey: { id: 1, publicKey: KEY, signature: SIGNATURE },
  oneTimePrekeyCount: 2,
  oneTimePrekeyIds: [1, 2],
  registeredAt: 10,
};

const VIEW_ENVELOPE: ServerViewEnvelope = {
  id: ENVELOPE_ID,
  sender: 'alice',
  recipient: 'bob',
  payloadBytes: 3,
  receivedAt: 20,
  payloadPreview: 'AAEC',
  payloadTruncated: false,
};

const VIEW_SNAPSHOT: ServerViewSnapshotFrame = {
  type: 'serverview.snapshot',
  seq: 0,
  at: 30,
  room: { createdAt: 5, lastActivityAt: 25 },
  participants: [VIEW_PARTICIPANT],
  envelopes: [VIEW_ENVELOPE],
  envelopeTotal: 1,
  envelopesTruncated: false,
};

const VIEW_EVENTS: ServerViewEvent[] = [
  { kind: 'participant.registered', participant: VIEW_PARTICIPANT },
  { kind: 'prekeys.added', pseudo: 'alice', oneTimePrekeyIds: [3] },
  { kind: 'bundle.served', requester: 'bob', target: 'alice', oneTimePrekeyId: 1 },
  { kind: 'bundle.served', requester: 'bob', target: 'alice', oneTimePrekeyId: null },
  { kind: 'envelope.stored', envelope: VIEW_ENVELOPE },
  { kind: 'envelope.delivered', id: ENVELOPE_ID, recipient: 'bob' },
  { kind: 'envelope.acknowledged', id: ENVELOPE_ID, recipient: 'bob' },
  { kind: 'connection.opened', pseudo: 'alice', step: 'register' },
  { kind: 'connection.closed', pseudo: 'alice' },
  { kind: 'room.activity', lastActivityAt: 40 },
  { kind: 'room.purged' },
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
  VIEW_SNAPSHOT,
  ...VIEW_EVENTS.map((event, index): RelayFrame => ({
    type: 'serverview.event',
    seq: index + 1,
    at: 50,
    event,
  })),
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

  it('rejects a server-view subscription that carries anything else', () => {
    const frame = { type: 'serverview.subscribe', pseudo: 'bob' };

    expect(clientFrameSchema.safeParse(frame).success).toBe(false);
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

  it('bounds the envelopes of a server-view snapshot', () => {
    const envelopes = Array.from({ length: SERVER_VIEW_MAX_ENVELOPES + 1 }, () => VIEW_ENVELOPE);

    expect(relayFrameSchema.safeParse({ ...VIEW_SNAPSHOT, envelopes }).success).toBe(false);
  });

  it('bounds the payload preview of a server-view envelope', () => {
    const atLimit = {
      ...VIEW_ENVELOPE,
      payloadPreview: 'A'.repeat(SERVER_VIEW_PAYLOAD_PREVIEW_CHARS),
    };
    const overLimit = { ...VIEW_ENVELOPE, payloadPreview: `${atLimit.payloadPreview}A` };

    expect(relayFrameSchema.safeParse({ ...VIEW_SNAPSHOT, envelopes: [atLimit] }).success).toBe(
      true,
    );
    expect(relayFrameSchema.safeParse({ ...VIEW_SNAPSHOT, envelopes: [overLimit] }).success).toBe(
      false,
    );
  });

  it('rejects a server-view event of an unknown kind, without a sequence number or at 0', () => {
    const frame = { type: 'serverview.event', seq: 1, at: 50, event: { kind: 'room.purged' } };

    expect(relayFrameSchema.safeParse(frame).success).toBe(true);
    expect(relayFrameSchema.safeParse({ ...frame, event: { kind: 'table.dump' } }).success).toBe(
      false,
    );
    expect(relayFrameSchema.safeParse({ ...frame, seq: undefined }).success).toBe(false);
    expect(relayFrameSchema.safeParse({ ...frame, seq: 0 }).success).toBe(false);
  });

  it('rejects a server-view participant whose key is not a 32-byte public key', () => {
    const participant = { ...VIEW_PARTICIPANT, identityKey: SIGNATURE };

    expect(
      relayFrameSchema.safeParse({ ...VIEW_SNAPSHOT, participants: [participant] }).success,
    ).toBe(false);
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

describe('names every plain object inherits', () => {
  /**
   * Names the pseudo and identifier patterns accept and that are also members
   * of `Object.prototype`. The schemas must treat them like any other name.
   */
  const INHERITED_NAMES = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'];

  it.each(INHERITED_NAMES)('accepts %j as a pseudo and as a client identifier', (name) => {
    const frames: ClientFrame[] = [
      { type: 'hello', pseudo: name },
      { type: 'bundle.request', pseudo: name },
      { type: 'envelope.send', recipient: name, payload: 'AAEC', clientId: name },
    ];

    expect(pseudoSchema.safeParse(name).success).toBe(true);
    for (const frame of frames) {
      expect(clientFrameSchema.parse(frame)).toEqual(frame);
    }
  });

  it.each(INHERITED_NAMES)('carries %j through the relay frames that name someone', (name) => {
    const frames: RelayFrame[] = [
      { type: 'hello.ack', pseudo: name, registered: false },
      { type: 'registered', pseudo: name, oneTimePrekeyCount: 0 },
      { type: 'presence', participants: [{ pseudo: name, online: true }] },
      { type: 'bundle.response', pseudo: name, bundle: null },
      { type: 'envelope.deliver', id: ENVELOPE_ID, sender: name, payload: 'AAEC', receivedAt: 1 },
      { type: 'envelope.accepted', id: ENVELOPE_ID, clientId: name, duplicate: false },
      { type: 'error', code: 'QUEUE_FULL', message: 'Full.', clientId: name },
      {
        ...VIEW_SNAPSHOT,
        participants: [{ ...VIEW_PARTICIPANT, pseudo: name }],
        envelopes: [{ ...VIEW_ENVELOPE, sender: name, recipient: name }],
      },
      {
        type: 'serverview.event',
        seq: 1,
        at: 1,
        event: { kind: 'bundle.served', requester: name, target: name, oneTimePrekeyId: null },
      },
    ];

    for (const frame of frames) {
      expect(relayFrameSchema.parse(frame)).toEqual(frame);
    }
  });

  it.each(INHERITED_NAMES)(
    'rejects %j as a frame type, an event kind, an error code or a role',
    (name) => {
      const event = { type: 'serverview.event', seq: 1, at: 1, event: { kind: name } };
      const snapshot = { ...VIEW_SNAPSHOT, participants: [{ ...VIEW_PARTICIPANT, role: name }] };

      expect(clientFrameSchema.safeParse({ type: name, pseudo: 'alice' }).success).toBe(false);
      expect(relayFrameSchema.safeParse({ type: name, pseudo: 'alice' }).success).toBe(false);
      expect(relayFrameSchema.safeParse(event).success).toBe(false);
      expect(relayFrameSchema.safeParse({ type: 'error', code: name, message: 'x' }).success).toBe(
        false,
      );
      expect(relayFrameSchema.safeParse(snapshot).success).toBe(false);
    },
  );

  it.each(INHERITED_NAMES)('rejects an unexpected field named %j in a client frame', (name) => {
    // A computed key creates an own property, also for "__proto__".
    const frame = { type: 'hello', pseudo: 'alice', [name]: 1 };

    expect(Object.keys(frame)).toContain(name);
    expect(clientFrameSchema.safeParse(frame).success).toBe(false);
  });

  it('rejects a client frame received with a "__proto__" key', () => {
    const frame: unknown = JSON.parse(
      '{"type":"hello","pseudo":"alice","__proto__":{"registered":true}}',
    );

    expect(clientFrameSchema.safeParse(frame).success).toBe(false);
  });

  it('drops a "__proto__" key of a relay frame and leaves prototypes alone', () => {
    const frame: unknown = JSON.parse(
      '{"type":"hello.ack","pseudo":"alice","registered":false,"__proto__":{"registered":true,"polluted":true}}',
    );

    const parsed = relayFrameSchema.parse(frame);

    expect(parsed).toEqual({ type: 'hello.ack', pseudo: 'alice', registered: false });
    expect(Object.keys(parsed)).toEqual(['type', 'pseudo', 'registered']);
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
    expect(Object.prototype).not.toHaveProperty('polluted');
  });
});
