/**
 * Helpers shared by the X3DH test files: a reproducible random source, bundle
 * assembly and trace lookups.
 *
 * Test-only: nothing here may be imported by application code. The random
 * source is predictable by design.
 */
import { hkdfSha256, type RandomSource } from '../primitives/index.ts';
import { X3dhError } from './errors.ts';
import type { X3dhTrace, X3dhTraceValue, X3dhValueName } from './trace.ts';
import type { PrekeyBundle, PublishedKeys } from './types.ts';

/**
 * Builds a reproducible random source: the n-th call returns bytes derived
 * from the label and n, so two sources with the same label yield the same keys
 * and different labels yield unrelated keys.
 *
 * @param label - Seed of the sequence, e.g. `"bob"`.
 * @returns A deterministic source, for tests and test vectors only.
 */
export function deterministicRandom(label: string): RandomSource {
  const seed = new TextEncoder().encode(label);
  let callCount = 0;
  return (byteLength) => {
    callCount += 1;
    return hkdfSha256({
      inputKeyMaterial: seed,
      salt: new Uint8Array(0),
      info: new TextEncoder().encode(`huis-clos test key ${String(callCount)}`),
      length: byteLength,
    });
  };
}

/**
 * Plays the server: picks what an initiator would receive from published keys.
 *
 * @param published - Keys a recipient uploaded.
 * @param withOneTimePrekey - Whether a one-time prekey is still available;
 *   when `true`, the first one is served.
 * @returns The prekey bundle.
 */
export function bundleFrom(published: PublishedKeys, withOneTimePrekey: boolean): PrekeyBundle {
  return {
    identityKey: published.identityKey,
    signedPrekey: published.signedPrekey,
    oneTimePrekey: withOneTimePrekey ? (published.oneTimePrekeys[0] ?? null) : null,
  };
}

/**
 * Lists every value of a trace, inputs and outputs, in step order.
 *
 * @param trace - Trace to flatten.
 * @returns All values; one value appears once per step that mentions it.
 */
export function traceValues(trace: X3dhTrace): X3dhTraceValue[] {
  return trace.steps.flatMap((step) =>
    step.kind === 'signature-verification' ? [...step.inputs] : [...step.inputs, step.output],
  );
}

/**
 * Finds a value of a trace by name.
 *
 * @param trace - Trace to search.
 * @param name - Stable identifier of the value.
 * @returns The bytes of the first matching value, or `undefined` when the
 *   trace has no such value.
 */
export function traceBytes(trace: X3dhTrace, name: X3dhValueName): Uint8Array | undefined {
  return traceValues(trace).find((value) => value.name === name)?.bytes;
}

/**
 * Runs a function and returns the code of the `X3dhError` it throws.
 *
 * @param action - Function expected to throw.
 * @returns The error code, or `undefined` when nothing or something else is thrown.
 */
export function thrownCode(action: () => unknown): string | undefined {
  try {
    action();
  } catch (error) {
    return error instanceof X3dhError ? error.code : undefined;
  }
  return undefined;
}
