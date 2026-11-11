/**
 * Reads the educational traces the conversation engine attaches to each
 * message and turns them into what the teaching mode displays: the key of the
 * message, its header, its ciphertext, the session opening (X3DH) and the
 * turns of the Diffie-Hellman ratchet.
 *
 * Exposes `viewMessageTrace`, `viewSessionOpening`, `ratchetTurnOf` and their
 * result types. Pure functions over the engine's trace types: no value is
 * computed or invented here, every byte string comes from a trace step, and
 * a secret erased after a reload stays `null` (D15). The step and value
 * identifiers read here are those of `protocol/x3dh/trace.ts` and
 * `protocol/double-ratchet/trace.ts`, as converted by
 * `features/conversation/trace.ts`.
 */
import type {
  ConversationMessage,
  EngineTraceDetail,
  EngineTraceStep,
  OperationTrace,
} from '../conversation/index.ts';

/** A byte string to display, with where it lives. */
export interface TracedValue {
  /** Lowercase hexadecimal value; `null` when it was a secret erased after a reload. */
  readonly hex: string | null;
  /** `true` when the value never leaves the tab; `false` when the relay sees it. */
  readonly secret: boolean;
}

/** The key that protected one message. */
export type MessageKeyView =
  | {
      /** Derived from the chain key of a sending or receiving chain. */
      readonly kind: 'chain';
      /** Chain the key belongs to. */
      readonly chain: 'sending' | 'receiving';
      /** Number of the message in its chain (N of the header). */
      readonly messageNumber: number;
      /** Chain key consumed to derive the message key. */
      readonly chainKey: TracedValue;
    }
  | {
      /** A key set aside earlier for a message that arrived late. */
      readonly kind: 'skipped';
      /** Number of the message in its chain. */
      readonly messageNumber: number;
      /** The message key set aside. */
      readonly messageKey: TracedValue;
    };

/** The header of a message, as it travels in the clear. */
export interface HeaderView {
  /** Ratchet public key of the sender (`dh`). */
  readonly ratchetKey: TracedValue;
  /** Length of the sender's previous sending chain (`pn`). */
  readonly previousChainLength: number;
  /** Number of the message in its chain (`n`). */
  readonly messageNumber: number;
}

/** Everything the teaching mode shows under one message. */
export interface MessageTraceView {
  /** `encrypt` for a sent message, `decrypt` for a received or rejected one, `none` without a trace. */
  readonly operation: 'encrypt' | 'decrypt' | 'none';
  /** Key of the message; `null` when the trace has none (rejected before decryption). */
  readonly key: MessageKeyView | null;
  /** Header of the message; `null` when the trace has none. */
  readonly header: HeaderView | null;
  /** Ciphertext followed by its 16-byte tag; `null` when the trace has none. */
  readonly ciphertext: TracedValue | null;
  /** Whether a Diffie-Hellman ratchet step ran on this message. */
  readonly ratchetStep: boolean;
  /** Number of message keys set aside because earlier messages were missing. */
  readonly skippedKeysStored: number;
  /** Why the message was rejected, as the ratchet reported it; `null` otherwise. */
  readonly rejectionReason: string | null;
  /** Whether the secrets of the trace were erased (message restored after a reload). */
  readonly secretsErased: boolean;
  /** Whether this message opened its session (it carries the X3DH trace). */
  readonly opensSession: boolean;
}

/**
 * Finds the first step of a kind.
 *
 * @param trace - Operation trace, or `null`.
 * @param kind - Step identifier.
 * @returns The step, or `undefined`.
 */
function stepOf(trace: OperationTrace | null, kind: string): EngineTraceStep | undefined {
  return trace?.steps.find((step) => step.kind === kind);
}

/**
 * Reads one value of a step by its label.
 *
 * @param step - Trace step.
 * @param label - Value identifier.
 * @returns The value, or `null` when the step does not hold it.
 */
function valueOf(step: EngineTraceStep | undefined, label: string): TracedValue | null {
  const value = step?.values.find((candidate) => candidate.label === label);
  return value === undefined ? null : { hex: value.hex, secret: value.secret };
}

/**
 * Reads a numeric detail of a step.
 *
 * @param step - Trace step.
 * @param name - Detail name.
 * @returns The number, or `null` when absent or not a number.
 */
function numberOf(step: EngineTraceStep | undefined, name: string): number | null {
  const detail: EngineTraceDetail | undefined = step?.details[name];
  return typeof detail === 'number' ? detail : null;
}

/**
 * Builds the view of the ratchet part of a message trace.
 *
 * @param message - Sent, received or rejected message.
 * @returns What the teaching mode shows under it.
 */
export function viewMessageTrace(message: ConversationMessage): MessageTraceView {
  const ratchet = message.trace.ratchet;
  const header = stepOf(ratchet, 'header');
  const advance = stepOf(ratchet, 'chain-advance');
  const skippedUsed = stepOf(ratchet, 'skipped-key-used');
  const dhRatchet = stepOf(ratchet, 'dh-ratchet');
  const rejected = stepOf(ratchet, 'rejected');
  const stored = stepOf(ratchet, 'skipped-keys-stored');

  let key: MessageKeyView | null = null;
  const chainKey = valueOf(advance, 'chainKeyBefore');
  const advanceNumber = numberOf(advance, 'messageNumber');
  const skippedKey = valueOf(skippedUsed, 'messageKey');
  const skippedNumber = numberOf(skippedUsed, 'messageNumber');
  if (skippedKey !== null && skippedNumber !== null) {
    key = { kind: 'skipped', messageNumber: skippedNumber, messageKey: skippedKey };
  } else if (chainKey !== null && advanceNumber !== null) {
    key = {
      kind: 'chain',
      chain: advance?.details.chain === 'receiving' ? 'receiving' : 'sending',
      messageNumber: advanceNumber,
      chainKey,
    };
  }

  const ratchetKey = valueOf(header, 'dhPublicKey');
  const previousChainLength = numberOf(header, 'previousChainLength');
  const headerNumber = numberOf(header, 'messageNumber');
  const reason = rejected?.details.reason;

  return {
    operation:
      ratchet === null ? 'none' : ratchet.operation === 'ratchet-encrypt' ? 'encrypt' : 'decrypt',
    key,
    header:
      ratchetKey === null || previousChainLength === null || headerNumber === null
        ? null
        : { ratchetKey, previousChainLength, messageNumber: headerNumber },
    ciphertext: valueOf(stepOf(ratchet, 'ciphertext'), 'ciphertext'),
    ratchetStep: dhRatchet?.details.performed === true,
    skippedKeysStored:
      stored?.values.filter((value) => value.label.endsWith('.messageKey')).length ?? 0,
    rejectionReason: typeof reason === 'string' ? reason : null,
    secretsErased: message.trace.secretsErased || (ratchet?.secretsErased ?? false),
    opensSession: message.trace.keyAgreement !== null,
  };
}

/**
 * Who turned the Diffie-Hellman ratchet with a message, if anyone: the
 * correspondent on a received message that carried a new ratchet key, this
 * tab on the first message of a new sending chain. The message that opens a
 * session is not a turn (its keys come from X3DH).
 *
 * @param message - Message of the conversation.
 * @returns `peer`, `self`, or `null` when the ratchet did not turn.
 */
export function ratchetTurnOf(message: ConversationMessage): 'peer' | 'self' | null {
  if (message.trace.keyAgreement !== null || message.status === 'rejected') {
    return null;
  }
  const view = viewMessageTrace(message);
  if (view.operation === 'decrypt' && view.ratchetStep) {
    return 'peer';
  }
  if (view.operation === 'encrypt' && view.header?.messageNumber === 0) {
    return 'self';
  }
  return null;
}

/** One Diffie-Hellman exchange of X3DH. */
export interface ExchangeView {
  /** `dh1` to `dh4`, numbered as in the specification. */
  readonly kind: 'dh1' | 'dh2' | 'dh3' | 'dh4';
  /** Output of the exchange (secret). */
  readonly output: TracedValue | null;
}

/** The X3DH run that opened a session, as the teaching mode shows it. */
export interface SessionOpeningView {
  /** Whether this tab opened the session (initiator) or answered it (recipient). */
  readonly role: 'initiator' | 'recipient';
  /** Whether the signature of the signed prekey was checked (initiator only). */
  readonly signatureChecked: boolean;
  /** Exchanges in order: three, or four with a one-time prekey. */
  readonly exchanges: readonly ExchangeView[];
  /** Shared key SK derived from the exchanges. */
  readonly sharedKey: TracedValue | null;
  /** Whether the secrets were erased after a reload. */
  readonly secretsErased: boolean;
}

/** Labels of the X3DH exchanges, in order. */
const EXCHANGES = ['dh1', 'dh2', 'dh3', 'dh4'] as const;

/**
 * Builds the view of the X3DH trace of a message.
 *
 * @param message - Message that opened a session.
 * @returns The view, or `null` when the message carries no X3DH trace.
 */
export function viewSessionOpening(message: ConversationMessage): SessionOpeningView | null {
  const trace = message.trace.keyAgreement;
  if (trace === null) {
    return null;
  }
  const exchanges: ExchangeView[] = [];
  for (const kind of EXCHANGES) {
    const step = stepOf(trace, kind);
    if (step !== undefined) {
      const output = step.values.find((value) => value.role === 'output');
      exchanges.push({
        kind,
        output: output === undefined ? null : { hex: output.hex, secret: output.secret },
      });
    }
  }
  return {
    role: trace.operation === 'x3dh-initiator' ? 'initiator' : 'recipient',
    signatureChecked: stepOf(trace, 'signature-verification') !== undefined,
    exchanges,
    sharedKey: valueOf(stepOf(trace, 'hkdf-sk'), 'SK'),
    secretsErased: message.trace.secretsErased || trace.secretsErased,
  };
}
