/**
 * Banner of a simulated key theft, at the top of the conversation: when the
 * state was copied, what the attacker holds since, the counters of the
 * simulation before and after the theft, and the button that ends it.
 *
 * Exposes `KeyTheftBanner`, its props and the `KeyTheftStrings` the
 * dictionaries implement (every text of the key-theft interface). Reads the
 * counters of the store's state, which result from real decryption attempts
 * (D11): nothing here is computed by a rule. Styles in key-theft.css.
 */
import { Button, Icon } from '../../components/ui/index.ts';
import type {
  KeyTheftCounts,
  KeyTheftNotEvaluatedReason,
  KeyTheftUnreadableReason,
} from './types.ts';
import './key-theft.css';

/** Texts of the key-theft interface. */
export interface KeyTheftStrings {
  /** Item of the "More" menu that starts the simulation. */
  readonly steal: string;
  /** Item of the "More" menu while a simulation runs. */
  readonly stop: string;
  /** Why the item is disabled: no session to copy. */
  readonly disabledReason: (peer: string) => string;
  /** Why the item is disabled: nobody to talk to yet. */
  readonly disabledNoPeer: string;
  /** Confirmation before the copy. */
  readonly dialog: {
    readonly title: string;
    readonly body: (peer: string) => readonly string[];
    readonly cancel: string;
    readonly confirm: string;
  };
  /** Banner of a running simulation. */
  readonly banner: {
    readonly title: (time: string) => string;
    readonly holds: (peer: string, time: string) => string;
    readonly otherPeer: (peer: string) => string;
    readonly countsCaption: string;
    readonly before: string;
    readonly after: string;
    readonly readable: string;
    readonly unreadable: string;
    readonly notEvaluated: string;
  };
  /** Separator in the thread at the instant of the theft. */
  readonly separator: (time: string) => string;
  /** Tags of the messages. */
  readonly tags: {
    readonly readable: string;
    readonly unreadable: (short: string) => string;
    readonly notEvaluated: string;
  };
  /** Text the attacker recovered, before the quote. */
  readonly recovered: string;
  /** Quotes the recovered text with the language's quotation marks. */
  readonly quote: (text: string) => string;
  /** Short reason of the tag, then the sentence under the message. */
  readonly unreadable: Readonly<
    Record<KeyTheftUnreadableReason, { readonly short: string; readonly sentence: string }>
  >;
  /** Sentence of an entry without a verdict. */
  readonly notEvaluated: Readonly<Record<KeyTheftNotEvaluatedReason, string>>;
  /** The two moments at which the session heals. */
  readonly recovery: {
    readonly victimTitle: string;
    readonly victimText: (peer: string) => string;
    readonly peerTitle: (peer: string) => string;
    readonly peerText: (peer: string) => string;
  };
  /** Teaching mode: the attacker's attempt under a message. */
  readonly trace: {
    readonly summary: string;
    readonly explainRead: string;
    readonly explainFailed: (reason: string) => string;
    readonly header: string;
    readonly heldKey: (number: string) => string;
    readonly victimCopy: (decrypted: boolean) => string;
    readonly sendingChain: (same: boolean, first: string | null, number: string) => string;
    readonly stolenRatchetKey: string;
    readonly headerRatchetKey: string;
    readonly messageKey: (number: string) => string;
    readonly ciphertext: (bytes: string) => string;
  };
}

/** Props of `KeyTheftBanner`. */
export interface KeyTheftBannerProps {
  /** Correspondent whose session was copied. */
  readonly peer: string;
  /** Instant of the theft, already formatted ("14:04"). */
  readonly time: string;
  /** Counters of the store. */
  readonly counts: KeyTheftCounts;
  /** Whether the conversation shown is another one than the stolen session. */
  readonly otherConversationShown: boolean;
  /** Ends the simulation. */
  readonly onStop: () => void;
  /** Formats a number for the language. */
  readonly formatNumber: (value: number) => string;
  /** Texts. */
  readonly strings: KeyTheftStrings;
}

/**
 * Renders the banner of the running simulation.
 *
 * @returns A labelled region with the explanation, a counters table and the stop button.
 */
export function KeyTheftBanner({
  peer,
  time,
  counts,
  otherConversationShown,
  onStop,
  formatNumber,
  strings,
}: KeyTheftBannerProps) {
  const texts = strings.banner;
  const title = texts.title(time);
  const rows = [
    { label: texts.before, period: counts.beforeTheft },
    { label: texts.after, period: counts.afterTheft },
  ];
  return (
    <section className="theft-banner" aria-label={title}>
      <Icon name="key" className="theft-banner__icon" />
      <div className="theft-banner__body">
        <p className="theft-banner__title">{title}</p>
        <p>{texts.holds(peer, time)}</p>
        {otherConversationShown ? <p>{texts.otherPeer(peer)}</p> : null}
      </div>
      <table className="theft-counts">
        <caption className="visually-hidden">{texts.countsCaption}</caption>
        <thead>
          <tr>
            <td />
            <th scope="col">{texts.readable}</th>
            <th scope="col">{texts.unreadable}</th>
            <th scope="col">{texts.notEvaluated}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label}>
              <th scope="row">{row.label}</th>
              <td className="theft-counts__readable">{formatNumber(row.period.readable)}</td>
              <td>{formatNumber(row.period.unreadable)}</td>
              <td>{formatNumber(row.period.notEvaluated)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="theft-banner__actions">
        <Button onClick={onStop}>{strings.stop}</Button>
      </div>
    </section>
  );
}
