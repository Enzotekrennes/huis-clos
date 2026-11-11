/**
 * Teaching mode under a message during a key-theft simulation: "How the
 * attacker tried to read this message", the attacker's attempt step by step,
 * with the same conventions as the encryption trace (amber disclosure,
 * values in monospace with where they live, secrets of the tab tagged).
 *
 * Exposes `AttackerTraceDisclosure` and its props. Everything shown comes
 * from the trace the store kept for the message (`KeyTheftMessage.trace`),
 * which records a real attempt; nothing is recomputed. The trace holds keys
 * of the stolen session: they are shown, never stored or sent.
 */
import { useState } from 'react';

import { Icon } from '../../components/ui/index.ts';
import type { AttackerTrace } from '../../protocol/attacker/index.ts';
import { CipherValue, formatHex, type PedagogyStrings } from '../pedagogy/index.ts';
import type { KeyTheftStrings } from './KeyTheftBanner.tsx';

/** Characters per byte in hexadecimal. */
const HEX_PER_BYTE = 2;

/** Props of `AttackerTraceDisclosure`. */
export interface AttackerTraceDisclosureProps {
  /** The attempt the store recorded. */
  readonly trace: AttackerTrace;
  /** Texts of the simulation. */
  readonly strings: KeyTheftStrings;
  /** Texts of the teaching mode (value locations, copy button). */
  readonly pedagogyStrings: PedagogyStrings;
  /** Formats a number for the language. */
  readonly formatNumber: (value: number) => string;
}

/**
 * Renders the disclosure, closed at first.
 *
 * @returns A `<details>` element with the steps of the attempt.
 */
export function AttackerTraceDisclosure({
  trace,
  strings,
  pedagogyStrings,
  formatNumber,
}: AttackerTraceDisclosureProps) {
  const [open, setOpen] = useState(false);
  const texts = strings.trace;
  const outcome = trace.steps.at(-1);
  const explain =
    outcome?.step === 'attacker-outcome'
      ? outcome.read
        ? texts.explainRead
        : texts.explainFailed(strings.unreadable[outcome.reason].sentence)
      : null;

  return (
    <details
      className="trace trace--attacker"
      open={open}
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary className="trace__summary">
        <Icon name="eye" />
        {texts.summary}
        <Icon name="chevron" className="trace__chevron" />
      </summary>
      <div className="trace__body">
        {explain === null ? null : <p className="trace__explain">{explain}</p>}
        {trace.steps.map((step, index) => {
          // Steps have no identity of their own; their order is the trace.
          const key = `${step.step}/${String(index)}`;
          switch (step.step) {
            case 'header':
              return (
                <div className="cipher-value" key={key}>
                  <div className="cipher-value__head">
                    <span className="cipher-value__label">{texts.header}</span>
                  </div>
                  <dl className="trace__fields">
                    <dt>dh</dt>
                    <dd>{formatHex(step.dhPublicKey.hex)}</dd>
                    <dt>pn</dt>
                    <dd>{formatNumber(step.previousChainLength)}</dd>
                    <dt>n</dt>
                    <dd>{formatNumber(step.messageNumber)}</dd>
                  </dl>
                </div>
              );
            case 'held-message-key':
              return (
                <CipherValue
                  key={key}
                  label={texts.heldKey(formatNumber(step.messageNumber))}
                  value={step.messageKey}
                  formatNumber={formatNumber}
                  strings={pedagogyStrings}
                />
              );
            case 'victim-copy-decrypt':
              // The key the copy derived, and the ciphertext it opened, come
              // from the decryption trace nested in this step.
              return (
                <div className="trace__group" key={key}>
                  <p className="trace__explain">{texts.victimCopy(step.decrypted)}</p>
                  {step.ratchet.steps.map((inner, innerIndex) => {
                    const innerKey = `${key}/${inner.step}/${String(innerIndex)}`;
                    if (inner.step === 'chain-advance') {
                      return (
                        <CipherValue
                          key={innerKey}
                          label={texts.messageKey(formatNumber(inner.messageNumber))}
                          value={inner.messageKey}
                          formatNumber={formatNumber}
                          strings={pedagogyStrings}
                        />
                      );
                    }
                    if (inner.step === 'ciphertext') {
                      return (
                        <CipherValue
                          key={innerKey}
                          label={texts.ciphertext(
                            formatNumber(inner.ciphertext.hex.length / HEX_PER_BYTE),
                          )}
                          value={inner.ciphertext}
                          formatNumber={formatNumber}
                          strings={pedagogyStrings}
                        />
                      );
                    }
                    return null;
                  })}
                </div>
              );
            case 'stolen-sending-chain':
              return (
                <div className="trace__group" key={key}>
                  <p className="trace__explain">
                    {texts.sendingChain(
                      step.sameChain,
                      step.firstStolenMessageNumber === null
                        ? null
                        : formatNumber(step.firstStolenMessageNumber),
                      formatNumber(step.messageNumber),
                    )}
                  </p>
                  <CipherValue
                    label={texts.stolenRatchetKey}
                    value={step.stolenRatchetPublicKey}
                    formatNumber={formatNumber}
                    strings={pedagogyStrings}
                  />
                  <CipherValue
                    label={texts.headerRatchetKey}
                    value={step.headerRatchetPublicKey}
                    formatNumber={formatNumber}
                    strings={pedagogyStrings}
                  />
                </div>
              );
            case 'chain-advance':
              return (
                <CipherValue
                  key={key}
                  label={texts.messageKey(formatNumber(step.messageNumber))}
                  value={step.messageKey}
                  formatNumber={formatNumber}
                  strings={pedagogyStrings}
                />
              );
            case 'ciphertext':
              return (
                <CipherValue
                  key={key}
                  label={texts.ciphertext(formatNumber(step.ciphertext.hex.length / HEX_PER_BYTE))}
                  value={step.ciphertext}
                  formatNumber={formatNumber}
                  strings={pedagogyStrings}
                />
              );
            case 'cipher-keys':
            case 'attacker-outcome':
              // The keys repeat the message key above; the outcome is the
              // explanation at the top.
              return null;
          }
        })}
      </div>
    </details>
  );
}
