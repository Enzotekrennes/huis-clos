/**
 * Educational traces as the conversation engine exposes them: one common
 * shape for the X3DH trace (values as bytes) and the Double Ratchet trace
 * (values as hex), and the filter that removes every secret before a trace
 * is persisted.
 *
 * Exposes the trace types, `fromX3dhTrace`, `fromRatchetTrace`,
 * `toPublicTrace`, `toPublicMessageTrace` and `listSecretValues`. A full
 * trace holds private keys, Diffie-Hellman outputs and message keys: it
 * stays in the memory of the tab. Only the output of `toPublicTrace` may be
 * written to the key store. The protocol modules are not modified; this file
 * only converts what they return. It carries no explanatory text: `kind` and
 * `label` are stable identifiers the interface maps to translated sentences.
 */
import type { RatchetTrace } from '../../protocol/double-ratchet/index.ts';
import { bytesToHex } from '../../protocol/primitives/index.ts';
import type { X3dhTrace, X3dhTraceValue } from '../../protocol/x3dh/index.ts';

/** Protocol a trace step belongs to. */
export type TraceProtocol = 'x3dh' | 'double-ratchet';

/**
 * Place of a value in its step: X3DH steps separate what goes in from what
 * comes out; Double Ratchet steps name each value instead (`value`).
 */
export type TraceValueRole = 'input' | 'output' | 'value';

/** One byte string of a trace step. */
export interface EngineTraceValue {
  /**
   * Stable identifier of the value within its step: the X3DH name
   * (`IK_A.public`, `DH1`, `SK`…) or the Double Ratchet field
   * (`chainKeyBefore`, `messageKey`, `keys[0].messageKey`…).
   */
  readonly label: string;
  /** Whether the value entered the step, left it, or is simply named. */
  readonly role: TraceValueRole;
  /**
   * Lowercase hexadecimal value; `null` when the value is secret and was
   * removed from a public trace.
   */
  readonly hex: string | null;
  /** `true` when the value must never leave the tab nor be persisted. */
  readonly secret: boolean;
}

/** A scalar attached to a step: counter, flag, chain name or rejection code. */
export type EngineTraceDetail = string | number | boolean | null;

/** One step of an operation, in the common shape. */
export interface EngineTraceStep {
  /** Protocol that ran the step. */
  readonly protocol: TraceProtocol;
  /**
   * Stable identifier of the step: the X3DH `kind` (`dh1`, `hkdf-sk`…) or
   * the Double Ratchet `step` (`header`, `dh-ratchet`, `chain-advance`…).
   */
  readonly kind: string;
  /** Byte strings of the step, in a stable order. */
  readonly values: readonly EngineTraceValue[];
  /** Scalars of the step, by field name (`messageNumber`, `performed`, `reason`…). */
  readonly details: Readonly<Record<string, EngineTraceDetail>>;
}

/** Which operation a trace records. */
export type TraceOperation =
  'x3dh-initiator' | 'x3dh-recipient' | 'ratchet-encrypt' | 'ratchet-decrypt';

/** Ordered record of one protocol operation. */
export interface OperationTrace {
  /** Operation that produced the steps. */
  readonly operation: TraceOperation;
  /** `true` when secret values were removed (`hex: null`); the steps are otherwise the same. */
  readonly secretsErased: boolean;
  /** Steps in execution order. */
  readonly steps: readonly EngineTraceStep[];
}

/** Everything the engine can show about how one message was processed. */
export interface MessageTrace {
  /**
   * Envelope payload as the relay sees it (base64url); `null` for a rejected
   * envelope, whose bytes are not kept.
   */
  readonly payload: string | null;
  /** X3DH run that opened the session, on the message that triggered it; `null` otherwise. */
  readonly keyAgreement: OperationTrace | null;
  /** Double Ratchet encryption or decryption; `null` when none ran. */
  readonly ratchet: OperationTrace | null;
  /**
   * `true` for a message restored from the key store: only the public part
   * of its trace was persisted, its secrets are gone for good.
   */
  readonly secretsErased: boolean;
}

/**
 * Converts one X3DH trace value to the common shape.
 *
 * @param value - Value as returned by the X3DH module.
 * @param role - Whether it is an input or the output of its step.
 * @returns The value with its bytes in hexadecimal.
 */
function fromX3dhValue(value: X3dhTraceValue, role: TraceValueRole): EngineTraceValue {
  return { label: value.name, role, hex: bytesToHex(value.bytes), secret: value.secret };
}

/**
 * Converts an X3DH trace to the common shape.
 *
 * @param trace - Trace returned by `initiateX3dh` or `respondX3dh`.
 * @returns The same steps, in order, with secrets still present.
 */
export function fromX3dhTrace(trace: X3dhTrace): OperationTrace {
  return {
    operation: trace.role === 'initiator' ? 'x3dh-initiator' : 'x3dh-recipient',
    secretsErased: false,
    steps: trace.steps.map((step) => ({
      protocol: 'x3dh',
      kind: step.kind,
      values: [
        ...step.inputs.map((input) => fromX3dhValue(input, 'input')),
        ...('output' in step ? [fromX3dhValue(step.output, 'output')] : []),
      ],
      details: {},
    })),
  };
}

/**
 * Tells whether a node of a Double Ratchet step is a byte string.
 *
 * @param node - Any field of a step.
 * @returns True for an object shaped `{ hex, secret }`.
 */
function isRatchetValue(node: object): node is { hex: string; secret: boolean } {
  return (
    'hex' in node &&
    typeof node.hex === 'string' &&
    'secret' in node &&
    typeof node.secret === 'boolean'
  );
}

/**
 * Walks one field of a Double Ratchet step and files what it finds: byte
 * strings as values, scalars as details. Nested lists (skipped keys) are
 * flattened with indexed labels such as `keys[2].messageKey`.
 *
 * @param node - Field content.
 * @param path - Label built so far.
 * @param values - Receives the byte strings.
 * @param details - Receives the scalars.
 */
function collectRatchetField(
  node: unknown,
  path: string,
  values: EngineTraceValue[],
  details: Record<string, EngineTraceDetail>,
): void {
  if (node === null || typeof node !== 'object') {
    if (
      node === null ||
      typeof node === 'string' ||
      typeof node === 'number' ||
      typeof node === 'boolean'
    ) {
      details[path] = node;
    }
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((item: unknown, index) => {
      collectRatchetField(item, `${path}[${String(index)}]`, values, details);
    });
    return;
  }
  if (isRatchetValue(node)) {
    values.push({ label: path, role: 'value', hex: node.hex, secret: node.secret });
    return;
  }
  for (const [key, child] of Object.entries(node)) {
    collectRatchetField(child, `${path}.${key}`, values, details);
  }
}

/**
 * Converts a Double Ratchet trace to the common shape.
 *
 * @param trace - Trace returned by `encrypt` or `decrypt`, or carried by a
 *   decryption error (it then ends with a `rejected` step).
 * @returns The same steps, in order, with secrets still present.
 */
export function fromRatchetTrace(trace: RatchetTrace): OperationTrace {
  return {
    operation: trace.operation === 'encrypt' ? 'ratchet-encrypt' : 'ratchet-decrypt',
    secretsErased: false,
    steps: trace.steps.map((step) => {
      const values: EngineTraceValue[] = [];
      const details: Record<string, EngineTraceDetail> = {};
      for (const [key, field] of Object.entries(step)) {
        if (key !== 'step') {
          collectRatchetField(field, key, values, details);
        }
      }
      return { protocol: 'double-ratchet', kind: step.step, values, details };
    }),
  };
}

/**
 * Removes every secret from a trace, so it can be persisted: the steps, the
 * labels and the public values (header, ciphertext, public keys) are kept,
 * each secret value keeps its label and flag but loses its bytes.
 *
 * @param trace - Full or already public trace.
 * @returns A new trace with `secretsErased: true` and `hex: null` on every
 *   value flagged `secret`. Shares no object with the input.
 */
export function toPublicTrace(trace: OperationTrace): OperationTrace {
  return {
    operation: trace.operation,
    secretsErased: true,
    steps: trace.steps.map((step) => ({
      protocol: step.protocol,
      kind: step.kind,
      values: step.values.map((value) => ({
        label: value.label,
        role: value.role,
        hex: value.secret ? null : value.hex,
        secret: value.secret,
      })),
      details: { ...step.details },
    })),
  };
}

/**
 * Removes every secret from the trace of a message; see `toPublicTrace`.
 *
 * @param trace - Trace of a message as kept in memory.
 * @returns The persistable trace, flagged `secretsErased: true`.
 */
export function toPublicMessageTrace(trace: MessageTrace): MessageTrace {
  return {
    payload: trace.payload,
    keyAgreement: trace.keyAgreement === null ? null : toPublicTrace(trace.keyAgreement),
    ratchet: trace.ratchet === null ? null : toPublicTrace(trace.ratchet),
    secretsErased: true,
  };
}

/**
 * Lists the secret values still present in the trace of a message, to check
 * that none of them reaches storage.
 *
 * @param trace - Trace of a message.
 * @returns The hexadecimal form of every value flagged `secret` that still
 *   has its bytes; empty for a public trace.
 */
export function listSecretValues(trace: MessageTrace): string[] {
  const secrets: string[] = [];
  for (const operation of [trace.keyAgreement, trace.ratchet]) {
    for (const step of operation?.steps ?? []) {
      for (const value of step.values) {
        if (value.secret && value.hex !== null) {
          secrets.push(value.hex);
        }
      }
    }
  }
  return secrets;
}
