/**
 * The "How this message was encrypted / decrypted" disclosure under a
 * message in teaching mode: one explanation sentence, then the key of the
 * message, its header and its ciphertext, in the order of the protocol.
 *
 * Exposes `MessageTraceDisclosure` and its props. Everything shown comes from
 * the engine's trace of the message (`viewMessageTrace`). A rejected envelope
 * shows its reason and the public values its trace kept, never any text. A
 * message restored after a reload says its secrets were erased (D15). The
 * header and ciphertext of a sent message still in the tab (held, or waiting
 * for the relay) are tagged as not sent yet.
 */
import type { ConversationMessage } from '../conversation/index.ts';
import { CipherValue, LocationTag, formatHex, type UnsentReason } from './CipherValue.tsx';
import type { PedagogyStrings } from './strings.ts';
import { TraceDetails } from './TraceDetails.tsx';
import { viewMessageTrace, type MessageTraceView } from './trace-view.ts';

/** Characters per byte in hexadecimal. */
const HEX_PER_BYTE = 2;

/** Props of `MessageTraceDisclosure`. */
export interface MessageTraceDisclosureProps {
  /** The message whose trace is shown. */
  readonly message: ConversationMessage;
  /** Whether the disclosure starts open (the latest message when the mode is switched on). */
  readonly defaultOpen: boolean;
  /** Translated reason of a rejected envelope; `null` for other messages. */
  readonly rejectionText: string | null;
  /** Formats a number for the language. */
  readonly formatNumber: (value: number) => string;
  /** Texts of the teaching mode. */
  readonly strings: PedagogyStrings;
}

/**
 * Picks the explanation sentence that matches what the trace shows.
 *
 * @param view - Trace view of the message.
 * @param message - The message.
 * @param rejectionText - Translated rejection reason.
 * @param format - Formats a number for the language.
 * @param strings - Texts of the teaching mode.
 * @returns The sentences, in reading order.
 */
function explanation(
  view: MessageTraceView,
  message: ConversationMessage,
  rejectionText: string | null,
  format: (value: number) => string,
  strings: PedagogyStrings,
): string[] {
  const explain = strings.message.explain;
  const sentences: string[] = [];
  const number = view.key === null ? null : format(view.key.messageNumber);
  if (message.status === 'rejected') {
    sentences.push(explain.rejected(rejectionText ?? view.rejectionReason ?? ''));
  } else if (view.operation === 'none' || number === null) {
    sentences.push(explain.noTrace);
  } else if (view.operation === 'encrypt') {
    if (view.opensSession) {
      sentences.push(explain.encryptFirst(message.peer));
    } else if (view.header?.messageNumber === 0) {
      sentences.push(explain.encryptNewChain(message.peer));
    } else {
      sentences.push(explain.encrypt(number));
    }
  } else if (view.opensSession) {
    sentences.push(explain.decryptFirst(message.peer));
  } else if (view.key?.kind === 'skipped') {
    sentences.push(explain.decryptSkipped(number));
  } else if (view.ratchetStep) {
    sentences.push(explain.decryptRatchet(message.peer, number));
  } else {
    sentences.push(explain.decrypt(number));
  }
  if (view.skippedKeysStored > 0) {
    sentences.push(explain.skippedStored(format(view.skippedKeysStored)));
  }
  if (view.secretsErased) {
    sentences.push(explain.erased);
  }
  return sentences;
}

/**
 * Renders the disclosure.
 *
 * @returns A `<details>` element under the message.
 */
export function MessageTraceDisclosure({
  message,
  defaultOpen,
  rejectionText,
  formatNumber,
  strings,
}: MessageTraceDisclosureProps) {
  const view = viewMessageTrace(message);
  const texts = strings.message;
  const unsent: UnsentReason | null =
    message.status === 'held' || message.status === 'pending' ? message.status : null;
  const summary =
    message.status === 'rejected'
      ? texts.summaryRejected
      : message.direction === 'sent'
        ? texts.summaryEncrypted
        : texts.summaryDecrypted;

  return (
    <TraceDetails summary={summary} defaultOpen={defaultOpen}>
      {explanation(view, message, rejectionText, formatNumber, strings).map((sentence) => (
        <p className="trace__explain" key={sentence}>
          {sentence}
        </p>
      ))}
      {view.key === null ? null : (
        <CipherValue
          label={
            view.key.kind === 'skipped'
              ? texts.skippedKey(formatNumber(view.key.messageNumber))
              : texts.chainKey(view.key.chain, formatNumber(view.key.messageNumber))
          }
          value={view.key.kind === 'skipped' ? view.key.messageKey : view.key.chainKey}
          formatNumber={formatNumber}
          strings={strings}
        />
      )}
      {view.header === null ? null : (
        <div className="cipher-value">
          <div className="cipher-value__head">
            <span className="cipher-value__label">{texts.header}</span>
            <LocationTag secret={view.header.ratchetKey.secret} unsent={unsent} strings={strings} />
          </div>
          <dl className="trace__fields">
            <dt>
              dh<span className="visually-hidden"> ({texts.headerFields.dh})</span>
            </dt>
            <dd>
              {view.header.ratchetKey.hex === null
                ? strings.erased
                : formatHex(view.header.ratchetKey.hex)}
            </dd>
            <dt>
              pn<span className="visually-hidden"> ({texts.headerFields.pn})</span>
            </dt>
            <dd>{formatNumber(view.header.previousChainLength)}</dd>
            <dt>
              n<span className="visually-hidden"> ({texts.headerFields.n})</span>
            </dt>
            <dd>{formatNumber(view.header.messageNumber)}</dd>
          </dl>
        </div>
      )}
      {view.ciphertext === null ? null : (
        <CipherValue
          label={texts.ciphertext(formatNumber((view.ciphertext.hex?.length ?? 0) / HEX_PER_BYTE))}
          value={view.ciphertext}
          unsent={unsent}
          formatNumber={formatNumber}
          strings={strings}
        />
      )}
    </TraceDetails>
  );
}
