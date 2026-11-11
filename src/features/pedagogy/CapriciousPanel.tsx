/**
 * The capricious network of the teaching mode: a switch that makes this tab
 * retain its outgoing envelopes after encryption, and the list of retained
 * envelopes, each to release (in any order) or to drop.
 *
 * Exposes `CapriciousPanel`, its props and `HeldMessage`. It only drives the
 * engine (`setCapriciousNetwork`, `releaseHeldEnvelope`, `dropHeldEnvelope`)
 * through its callbacks: releasing two messages in reverse order shows the
 * correspondent putting them back in order from their header numbers; a
 * dropped one shows a gap the ratchet tolerates.
 */
import { Button, Switch } from '../../components/ui/index.ts';
import type { PedagogyStrings } from './strings.ts';

/** A retained envelope, with what the visitor wrote in it. */
export interface HeldMessage {
  /** Identifier of the message the envelope carries. */
  readonly messageId: string;
  /** Pseudo of the recipient. */
  readonly peer: string;
  /** Text of the message, as this tab wrote it. */
  readonly text: string;
}

/** Props of `CapriciousPanel`. */
export interface CapriciousPanelProps {
  /** Whether new outgoing envelopes are retained. */
  readonly enabled: boolean;
  /** Retained envelopes, in the order they were encrypted. */
  readonly held: readonly HeldMessage[];
  /** Turns retention on or off (off releases everything, oldest first). */
  readonly onToggle: (enabled: boolean) => void;
  /** Sends one retained envelope now. */
  readonly onRelease: (messageId: string) => void;
  /** Drops one retained envelope; its message becomes "not sent". */
  readonly onDrop: (messageId: string) => void;
  /** Formats a number for the language. */
  readonly formatNumber: (value: number) => string;
  /** Texts of the teaching mode. */
  readonly strings: PedagogyStrings;
}

/**
 * Renders the switch, the explanation and the retained envelopes.
 *
 * @returns The panel section.
 */
export function CapriciousPanel({
  enabled,
  held,
  onToggle,
  onRelease,
  onDrop,
  formatNumber,
  strings,
}: CapriciousPanelProps) {
  const texts = strings.capricious;
  return (
    <section className="capricious" aria-labelledby="capricious-title">
      <div className="capricious__head">
        <h2 className="capricious__title" id="capricious-title">
          {texts.title}
        </h2>
        <Switch label={texts.toggle} checked={enabled} onChange={onToggle} />
      </div>
      <p className="capricious__explain">{texts.explain}</p>
      {held.length === 0 ? (
        enabled ? (
          <p className="capricious__empty">{texts.empty}</p>
        ) : null
      ) : (
        <ol className="capricious__list">
          {held.map((message, index) => (
            <li className="capricious__item" key={message.messageId}>
              <div className="capricious__text">
                <span className="capricious__meta">
                  {texts.held(formatNumber(index + 1), message.peer)}
                </span>
                <span className="capricious__message">{message.text}</span>
              </div>
              <div className="capricious__actions">
                <Button
                  icon="send"
                  aria-label={texts.releaseLabel(message.text)}
                  onClick={() => {
                    onRelease(message.messageId);
                  }}
                >
                  {texts.release}
                </Button>
                <Button
                  variant="danger"
                  aria-label={texts.dropLabel(message.text)}
                  onClick={() => {
                    onDrop(message.messageId);
                  }}
                >
                  {texts.drop}
                </Button>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
