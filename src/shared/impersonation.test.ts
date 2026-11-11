/**
 * Tests of the rule of the malicious mode: who stands in for whom, for whom.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { actualCounterpart, type Impersonation } from './impersonation.ts';

const MALLORY_AS_BOB: Impersonation = { intruder: 'Mallory', target: 'Bob' };

describe('actualCounterpart', () => {
  it('is the named participant while the room has no intruder', () => {
    expect(actualCounterpart('Alice', 'Bob', null)).toBe('Bob');
    expect(actualCounterpart('Bob', 'Alice', null)).toBe('Alice');
  });

  it('is the intruder when another participant names the target', () => {
    expect(actualCounterpart('Alice', 'Bob', MALLORY_AS_BOB)).toBe('Mallory');
  });

  it('is the target itself when the target names itself', () => {
    // Bob is "someone else than the intruder": he too is served the swap.
    expect(actualCounterpart('Bob', 'Bob', MALLORY_AS_BOB)).toBe('Mallory');
  });

  it('leaves the intruder dealing with its real target', () => {
    expect(actualCounterpart('Mallory', 'Bob', MALLORY_AS_BOB)).toBe('Bob');
  });

  it('leaves every other participant as named', () => {
    expect(actualCounterpart('Bob', 'Alice', MALLORY_AS_BOB)).toBe('Alice');
    expect(actualCounterpart('Alice', 'Mallory', MALLORY_AS_BOB)).toBe('Mallory');
    expect(actualCounterpart('Mallory', 'Alice', MALLORY_AS_BOB)).toBe('Alice');
    expect(actualCounterpart('Bob', 'Mallory', MALLORY_AS_BOB)).toBe('Mallory');
  });

  it.each(['constructor', '__proto__', 'toString'])(
    'compares pseudos as plain strings when one is %j',
    (pseudo) => {
      expect(actualCounterpart('Alice', pseudo, { intruder: 'Mallory', target: pseudo })).toBe(
        'Mallory',
      );
      expect(actualCounterpart('Alice', pseudo, { intruder: pseudo, target: 'Bob' })).toBe(pseudo);
      expect(actualCounterpart(pseudo, 'Bob', { intruder: pseudo, target: 'Bob' })).toBe('Bob');
      expect(actualCounterpart(pseudo, 'Bob', MALLORY_AS_BOB)).toBe('Mallory');
    },
  );
});
