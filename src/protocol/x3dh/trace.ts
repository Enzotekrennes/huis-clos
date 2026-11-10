/**
 * Educational trace of an X3DH run: the ordered list of steps one party
 * executed, with the values that went in and came out of each step.
 *
 * The trace carries no explanatory text: `kind` and `name` are stable
 * identifiers the interface maps to translated sentences. It is plain data
 * (strings, booleans, `Uint8Array`), so it survives a structured clone
 * (IndexedDB, `postMessage`).
 *
 * A trace contains secrets (private keys, Diffie-Hellman outputs, the shared
 * key), each flagged `secret: true`. The whole trace must never leave the
 * browser tab; see `agreement.ts` for what this implies for forward secrecy.
 */

/**
 * Stable identifier of a value shown in the trace, in the notation of the
 * specification (`_A`: initiator, `_B`: recipient).
 *
 * - `IK_*.public`: Ed25519 identity public key, as published.
 * - `IK_*.dh-public` / `IK_*.dh-private`: the same identity key converted to
 *   X25519 for Diffie-Hellman.
 * - `SPK_B.*`: recipient's signed prekey and its signature.
 * - `OPK_B.*`: recipient's one-time prekey.
 * - `EK_A.*`: initiator's ephemeral key.
 * - `DH1` to `DH4`: Diffie-Hellman outputs.
 * - `F`, `salt`, `info`: fixed HKDF inputs; `key-material`: `F || DH1 || …`.
 * - `SK`: shared key; `AD`: associated data.
 */
export type X3dhValueName =
  | 'IK_A.public'
  | 'IK_A.dh-public'
  | 'IK_A.dh-private'
  | 'IK_B.public'
  | 'IK_B.dh-public'
  | 'IK_B.dh-private'
  | 'SPK_B.public'
  | 'SPK_B.private'
  | 'SPK_B.signature'
  | 'OPK_B.public'
  | 'OPK_B.private'
  | 'EK_A.public'
  | 'EK_A.private'
  | 'DH1'
  | 'DH2'
  | 'DH3'
  | 'DH4'
  | 'F'
  | 'key-material'
  | 'salt'
  | 'info'
  | 'SK'
  | 'AD';

/** One named value of a trace step. */
export interface X3dhTraceValue {
  /** Stable identifier of the value. */
  readonly name: X3dhValueName;
  /** Copy of the value, taken when the step ran. */
  readonly bytes: Uint8Array;
  /** `true` when the value must never leave the browser tab. */
  readonly secret: boolean;
}

/** Identifier of a Diffie-Hellman step, numbered as in the specification (§3.3). */
export type DiffieHellmanStepKind = 'dh1' | 'dh2' | 'dh3' | 'dh4';

/**
 * The initiator checked the signature of the signed prekey and it is valid
 * (a failed check raises an error and produces no trace).
 */
export interface SignatureVerificationStep {
  readonly kind: 'signature-verification';
  /** Signer's identity key, the signed prekey and the signature. */
  readonly inputs: readonly X3dhTraceValue[];
}

/** One Diffie-Hellman exchange. */
export interface DiffieHellmanStep {
  readonly kind: DiffieHellmanStepKind;
  /** The local private key, then the peer public key. */
  readonly inputs: readonly X3dhTraceValue[];
  /** The Diffie-Hellman output. */
  readonly output: X3dhTraceValue;
}

/** Assembly of the HKDF input: `F || DH1 || DH2 || DH3 [|| DH4]`. */
export interface ConcatenationStep {
  readonly kind: 'concatenation';
  /** `F`, then the Diffie-Hellman outputs in order. */
  readonly inputs: readonly X3dhTraceValue[];
  /** The concatenated key material. */
  readonly output: X3dhTraceValue;
}

/** Derivation of the shared key SK with HKDF-SHA-256. */
export interface KeyDerivationStep {
  readonly kind: 'hkdf-sk';
  /** The key material, the salt and the info. */
  readonly inputs: readonly X3dhTraceValue[];
  /** The shared key SK. */
  readonly output: X3dhTraceValue;
}

/** Computation of the associated data `AD = Encode(IK_A) || Encode(IK_B)`. */
export interface AssociatedDataStep {
  readonly kind: 'associated-data';
  /** Both identity public keys, initiator first. */
  readonly inputs: readonly X3dhTraceValue[];
  /** The associated data. */
  readonly output: X3dhTraceValue;
}

/** One step of an X3DH run; `kind` is the discriminant. */
export type X3dhTraceStep =
  | SignatureVerificationStep
  | DiffieHellmanStep
  | ConcatenationStep
  | KeyDerivationStep
  | AssociatedDataStep;

/** Which side of the agreement produced a trace. */
export type X3dhRole = 'initiator' | 'recipient';

/** Trace of one X3DH run by one party. */
export interface X3dhTrace {
  /** Side that ran the steps. */
  readonly role: X3dhRole;
  /**
   * Steps in execution order: `signature-verification` (initiator only),
   * `dh1`, `dh2`, `dh3`, `dh4` (only with a one-time prekey), `concatenation`,
   * `hkdf-sk`, `associated-data`.
   */
  readonly steps: readonly X3dhTraceStep[];
}

/**
 * Builds a trace value from live bytes.
 *
 * @param name - Stable identifier of the value.
 * @param bytes - Current value; copied, so later changes to the source do not alter the trace.
 * @param secret - Whether the value must never leave the browser tab.
 * @returns The trace value.
 */
export function traceValue(
  name: X3dhValueName,
  bytes: Uint8Array,
  secret: boolean,
): X3dhTraceValue {
  return { name, bytes: Uint8Array.from(bytes), secret };
}
