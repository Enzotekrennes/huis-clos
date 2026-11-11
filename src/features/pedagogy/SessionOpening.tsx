/**
 * Event card of a session opening (X3DH), placed in the thread before the
 * message that opened it, and, in teaching mode, its step-by-step detail:
 * signature check, the Diffie-Hellman exchanges and the shared key.
 *
 * Exposes `SessionOpening` and its props. The pill is a fact of the
 * conversation and is always shown; the detail appears in teaching mode
 * only. Every value comes from the engine's X3DH trace (`viewSessionOpening`).
 * The detail is also where the teaching mode says, once per session, that
 * the secrets it shows are a copy kept in the tab's memory until a reload,
 * not something the session state still holds (D15).
 */
import { Icon } from '../../components/ui/index.ts';
import type { ConversationMessage } from '../conversation/index.ts';
import { CipherValue } from './CipherValue.tsx';
import type { PedagogyStrings } from './strings.ts';
import { TraceDetails } from './TraceDetails.tsx';
import { viewSessionOpening } from './trace-view.ts';

/** Props of `SessionOpening`. */
export interface SessionOpeningProps {
  /** The message whose trace holds the X3DH run. */
  readonly message: ConversationMessage;
  /** Pseudo of this tab. */
  readonly self: string;
  /** Local time of the opening, already formatted. */
  readonly time: string;
  /** Whether the teaching mode is on. */
  readonly pedagogy: boolean;
  /** Whether the detail starts open. */
  readonly defaultOpen: boolean;
  /** Formats a number for the language. */
  readonly formatNumber: (value: number) => string;
  /** Texts of the teaching mode. */
  readonly strings: PedagogyStrings;
}

/**
 * Renders the pill and, in teaching mode, the detail.
 *
 * @returns The event card, or nothing when the message carries no X3DH trace.
 */
export function SessionOpening({
  message,
  self,
  time,
  pedagogy,
  defaultOpen,
  formatNumber,
  strings,
}: SessionOpeningProps) {
  const view = viewSessionOpening(message);
  if (view === null) {
    return null;
  }
  const texts = strings.session;
  const peer = message.peer;
  // In the specification's notation, A opened the session and B answered it.
  const [a, b] = view.role === 'initiator' ? [self, peer] : [peer, self];
  const exchanges = formatNumber(view.exchanges.length);

  return (
    // Not live: the message after it is announced; its detail is read on demand.
    <div className="session-opening" aria-live="off">
      <p className="session-opening__pill">
        <Icon name="lock" />
        <span>{texts.pill(peer, time)}</span>
      </p>
      {pedagogy ? (
        <TraceDetails summary={texts.summary} defaultOpen={defaultOpen} centered>
          <p className="trace__explain">
            {view.role === 'initiator'
              ? texts.explainInitiator(peer, exchanges)
              : texts.explainRecipient(peer, exchanges)}
          </p>
          <p className="trace__explain">
            {view.secretsErased ? strings.message.explain.erased : texts.memoryCopy}
          </p>
          {view.signatureChecked ? (
            <p className="session-opening__check">
              <Icon name="shield-check" size="small" />
              {texts.signature(b)}
            </p>
          ) : null}
          <ol className="session-opening__steps">
            {view.exchanges.map((exchange) => (
              <li key={exchange.kind}>
                <span className="session-opening__step">{exchange.kind.toUpperCase()}</span>
                {exchange.output === null ? (
                  <span>{texts.exchanges[exchange.kind](a, b)}</span>
                ) : (
                  <CipherValue
                    label={texts.exchanges[exchange.kind](a, b)}
                    value={exchange.output}
                    formatNumber={formatNumber}
                    strings={strings}
                  />
                )}
              </li>
            ))}
            {view.sharedKey === null ? null : (
              <li>
                <span className="session-opening__step">SK</span>
                <CipherValue
                  label={`${texts.sharedKey} · ${texts.sharedKeyFormula}`}
                  value={view.sharedKey}
                  formatNumber={formatNumber}
                  strings={strings}
                />
              </li>
            )}
          </ol>
        </TraceDetails>
      ) : null}
    </div>
  );
}
