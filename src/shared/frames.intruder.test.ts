/**
 * Unit tests of the frame schemas added for the identity verification and
 * the intruder of the interception demo: the intruder's declaration in
 * `register`, the identity key request and its answer, the role in presence,
 * the refusal codes, and what the server view says about the malicious mode.
 * Frames written before these additions stay valid.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { encodeBase64Url } from './base64url.ts';
import {
  type ClientFrame,
  clientFrameSchema,
  intruderDeclarationSchema,
  participantRoleSchema,
  relayErrorCodeSchema,
  type RelayFrame,
  relayFrameSchema,
  type ServerViewEvent,
  serverViewEventSchema,
} from './frames.ts';

const KEY = encodeBase64Url(new Uint8Array(32).fill(1));
const SIGNATURE = encodeBase64Url(new Uint8Array(64).fill(2));
const ENVELOPE_ID = '3f2b8c1e-5d4a-4b6f-9e7a-1c2d3e4f5a6b';

/** Pseudos the pattern accepts and every plain object answers to. */
const INHERITED_NAMES = ['constructor', '__proto__', 'toString'];

const REGISTER: ClientFrame = {
  type: 'register',
  pseudo: 'mallory',
  identityKey: KEY,
  signedPrekey: { id: 1, publicKey: KEY, signature: SIGNATURE },
  oneTimePrekeys: [{ id: 1, publicKey: KEY }],
  challengeSignature: SIGNATURE,
};

const SNAPSHOT: RelayFrame = {
  type: 'serverview.snapshot',
  seq: 0,
  at: 30,
  room: { createdAt: 1, lastActivityAt: 2 },
  participants: [],
  envelopes: [],
  envelopeTotal: 0,
  envelopesTruncated: false,
};

describe('register with an intruder declaration', () => {
  it('accepts a registration without a declaration, as before', () => {
    expect(clientFrameSchema.parse(REGISTER)).toEqual(REGISTER);
  });

  it.each(['bob', 'a', 'a'.repeat(24), ...INHERITED_NAMES])(
    'accepts a declaration that targets %j',
    (target) => {
      const frame = { ...REGISTER, intruder: { target } };

      const parsed = clientFrameSchema.parse(JSON.parse(JSON.stringify(frame)));

      expect(parsed).toEqual(frame);
      // The declaration is a plain object with one own field, whatever the name.
      expect(parsed).toMatchObject({ intruder: { target } });
      expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
    },
  );

  it.each([
    ['an empty declaration', {}],
    ['a malformed target', { target: 'not a pseudo!' }],
    ['an empty target', { target: '' }],
    ['a target that is too long', { target: 'a'.repeat(25) }],
    ['a target that is not text', { target: 7 }],
    ['a null target', { target: null }],
    ['several targets', { target: ['alice', 'bob'] }],
    ['an unknown field', { target: 'bob', silent: true }],
    ['a declaration that is not an object', 'bob'],
    ['a declaration that is true', true],
    ['a null declaration', null],
  ])('rejects %s', (_label, intruder) => {
    expect(clientFrameSchema.safeParse({ ...REGISTER, intruder }).success).toBe(false);
  });

  it('rejects a role or a target given outside the declaration', () => {
    expect(clientFrameSchema.safeParse({ ...REGISTER, role: 'intruder' }).success).toBe(false);
    expect(clientFrameSchema.safeParse({ ...REGISTER, impersonationTarget: 'bob' }).success).toBe(
      false,
    );
  });

  it('accepts a declaration on no other client frame', () => {
    const intruder = { target: 'bob' };
    for (const frame of [
      { type: 'hello', pseudo: 'mallory', intruder },
      { type: 'auth', pseudo: 'mallory', challengeSignature: SIGNATURE, intruder },
      { type: 'bundle.request', pseudo: 'bob', intruder },
      { type: 'identity.request', pseudo: 'bob', intruder },
    ]) {
      expect(clientFrameSchema.safeParse(frame).success).toBe(false);
    }
  });

  it('exposes the declaration and the two roles on their own', () => {
    expect(intruderDeclarationSchema.parse({ target: 'bob' })).toEqual({ target: 'bob' });
    expect(participantRoleSchema.options).toEqual(['member', 'intruder']);
  });
});

describe('identity.request and identity.response', () => {
  it.each(['bob', ...INHERITED_NAMES])('accepts a request and its answer for %j', (pseudo) => {
    const request = { type: 'identity.request', pseudo };
    const answer = { type: 'identity.response', pseudo, identityKey: KEY };

    expect(clientFrameSchema.parse(JSON.parse(JSON.stringify(request)))).toEqual(request);
    expect(relayFrameSchema.parse(JSON.parse(JSON.stringify(answer)))).toEqual(answer);
  });

  it('accepts an answer without a key for an unknown pseudo', () => {
    const answer = { type: 'identity.response', pseudo: 'nobody', identityKey: null };

    expect(relayFrameSchema.parse(answer)).toEqual(answer);
  });

  it('rejects a request without a pseudo, with a malformed one or with another field', () => {
    expect(clientFrameSchema.safeParse({ type: 'identity.request' }).success).toBe(false);
    expect(clientFrameSchema.safeParse({ type: 'identity.request', pseudo: 'b ob' }).success).toBe(
      false,
    );
    expect(
      clientFrameSchema.safeParse({ type: 'identity.request', pseudo: 'bob', consume: false })
        .success,
    ).toBe(false);
  });

  it('rejects an answer whose key is missing or is not a 32-byte public key', () => {
    const answer = { type: 'identity.response', pseudo: 'bob' };

    expect(relayFrameSchema.safeParse(answer).success).toBe(false);
    for (const identityKey of [encodeBase64Url(new Uint8Array(31)), SIGNATURE, `${KEY}=`, 7]) {
      expect(relayFrameSchema.safeParse({ ...answer, identityKey }).success).toBe(false);
    }
  });
});

describe('presence with roles', () => {
  it('accepts a role per participant, and a participant without one', () => {
    const frame = {
      type: 'presence',
      participants: [
        { pseudo: 'alice', online: true, role: 'member' },
        { pseudo: 'mallory', online: true, role: 'intruder' },
        { pseudo: 'bob', online: false },
      ],
    };

    expect(relayFrameSchema.parse(frame)).toEqual(frame);
  });

  it('rejects a role that is not one of the two', () => {
    for (const role of ['admin', '', null, 1, 'Intruder']) {
      expect(
        relayFrameSchema.safeParse({
          type: 'presence',
          participants: [{ pseudo: 'alice', online: true, role }],
        }).success,
      ).toBe(false);
    }
  });
});

describe('refusal codes of an intruder registration', () => {
  it.each(['INVALID_INTRUDER_TARGET', 'INTRUDER_ALREADY_PRESENT', 'ROLE_MISMATCH'])(
    'accepts an error frame with the code %s',
    (code) => {
      expect(relayErrorCodeSchema.safeParse(code).success).toBe(true);
      expect(relayFrameSchema.safeParse({ type: 'error', code, message: 'Refused.' }).success).toBe(
        true,
      );
    },
  );
});

describe('server view of the malicious mode', () => {
  it('accepts a snapshot with, with a null and without an impersonation target', () => {
    for (const room of [
      { createdAt: 1, lastActivityAt: 2, impersonationTarget: 'bob' },
      { createdAt: 1, lastActivityAt: 2, impersonationTarget: null },
      { createdAt: 1, lastActivityAt: 2 },
    ]) {
      expect(relayFrameSchema.parse({ ...SNAPSHOT, room })).toEqual({ ...SNAPSHOT, room });
    }
  });

  it('rejects a snapshot whose impersonation target is not a pseudo', () => {
    for (const impersonationTarget of ['not a pseudo!', '', 7, ['bob']]) {
      expect(
        relayFrameSchema.safeParse({
          ...SNAPSHOT,
          room: { createdAt: 1, lastActivityAt: 2, impersonationTarget },
        }).success,
      ).toBe(false);
    }
  });

  const EVENTS: ServerViewEvent[] = [
    { kind: 'impersonation.started', intruder: 'mallory', target: 'bob' },
    { kind: 'identity.served', requester: 'alice', target: 'bob' },
    { kind: 'identity.served', requester: 'alice', target: 'bob', substitutedBy: 'mallory' },
    { kind: 'bundle.served', requester: 'alice', target: 'bob', oneTimePrekeyId: 3 },
    {
      kind: 'bundle.served',
      requester: 'alice',
      target: 'bob',
      oneTimePrekeyId: null,
      substitutedBy: 'mallory',
    },
    { kind: 'envelope.delivered', id: ENVELOPE_ID, recipient: 'bob' },
    { kind: 'envelope.delivered', id: ENVELOPE_ID, recipient: 'mallory', addressedTo: 'bob' },
  ];

  it.each(EVENTS)('accepts the event $kind, with or without a swap', (event) => {
    expect(serverViewEventSchema.parse(event)).toEqual(event);
    expect(relayFrameSchema.parse({ type: 'serverview.event', seq: 1, at: 5, event })).toEqual({
      type: 'serverview.event',
      seq: 1,
      at: 5,
      event,
    });
  });

  it.each(INHERITED_NAMES)('carries %j as intruder, target and substitute', (name) => {
    for (const event of [
      { kind: 'impersonation.started', intruder: name, target: name },
      { kind: 'identity.served', requester: name, target: name, substitutedBy: name },
      { kind: 'envelope.delivered', id: ENVELOPE_ID, recipient: name, addressedTo: name },
    ]) {
      expect(serverViewEventSchema.parse(JSON.parse(JSON.stringify(event)))).toEqual(event);
    }
  });

  it('rejects an event of the malicious mode with a missing or malformed pseudo', () => {
    for (const event of [
      { kind: 'impersonation.started', intruder: 'mallory' },
      { kind: 'impersonation.started', target: 'bob' },
      { kind: 'impersonation.started', intruder: 'mal lory', target: 'bob' },
      { kind: 'identity.served', requester: 'alice' },
      { kind: 'identity.served', requester: 'alice', target: 'bob', substitutedBy: '' },
      { kind: 'bundle.served', requester: 'a', target: 'b', oneTimePrekeyId: 1, substitutedBy: 7 },
      { kind: 'envelope.delivered', id: ENVELOPE_ID, recipient: 'mallory', addressedTo: 'b ob' },
    ]) {
      expect(serverViewEventSchema.safeParse(event).success).toBe(false);
    }
  });
});
