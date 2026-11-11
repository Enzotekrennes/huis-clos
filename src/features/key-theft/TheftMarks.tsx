/**
 * What the key-theft simulation adds to the thread: the tag of each message
 * (readable, unreadable or not evaluated by the attacker), the sentence
 * under it (the text the attacker recovered, or why there is none), the
 * separator at the instant of the theft, and the two moments at which the
 * session heals.
 *
 * Exposes `TheftTag`, `TheftNote`, `TheftSeparator`, `RecoveryMark` and
 * their props. Every mark comes from the store's verdict, which is the
 * result of a real decryption attempt with the copied state (D11). Each
 * status combines an icon, words and a pattern: a hatched band beside the
 * bubble (readable), a dotted rule (unreadable), a dashed rule (not
 * evaluated); the hatching never runs behind text. Styles in key-theft.css.
 */
import { Icon, type IconName } from '../../components/ui/index.ts';
import type { KeyTheftStrings } from './KeyTheftBanner.tsx';
import type { KeyTheftVerdict } from './types.ts';
import './key-theft.css';

/** Icon of each verdict. */
const ICONS: Readonly<Record<KeyTheftVerdict['status'], IconName>> = {
  readable: 'eye',
  unreadable: 'lock',
  'not-evaluated': 'info',
};

/** Props of `TheftTag` and `TheftNote`. */
export interface TheftVerdictProps {
  /** Verdict of the store for the message. */
  readonly verdict: KeyTheftVerdict;
  /** Texts. */
  readonly strings: KeyTheftStrings;
}

/**
 * Tag of the meta line: icon and status in words.
 *
 * @returns A `span`.
 */
export function TheftTag({ verdict, strings }: TheftVerdictProps) {
  const label =
    verdict.status === 'readable'
      ? strings.tags.readable
      : verdict.status === 'unreadable'
        ? strings.tags.unreadable(strings.unreadable[verdict.reason].short)
        : strings.tags.notEvaluated;
  return (
    <span className={`theft-tag theft-tag--${verdict.status}`}>
      <Icon name={ICONS[verdict.status]} size="small" />
      {label}
    </span>
  );
}

/**
 * Sentence under the message: the recovered text, or the reason in one sentence.
 *
 * @returns A paragraph.
 */
export function TheftNote({ verdict, strings }: TheftVerdictProps) {
  if (verdict.status === 'readable') {
    return (
      <p className="theft-note theft-note--readable">
        <span className="theft-note__label">{strings.recovered}</span> {strings.quote(verdict.text)}
      </p>
    );
  }
  return (
    <p className={`theft-note theft-note--${verdict.status}`}>
      {verdict.status === 'unreadable'
        ? strings.unreadable[verdict.reason].sentence
        : strings.notEvaluated[verdict.reason]}
    </p>
  );
}

/** Props of `TheftSeparator`. */
export interface TheftSeparatorProps {
  /** Instant of the theft, already formatted. */
  readonly time: string;
  /** Texts. */
  readonly strings: KeyTheftStrings;
}

/**
 * Dashed line across the thread at the instant of the theft.
 *
 * @returns A separator with its label.
 */
export function TheftSeparator({ time, strings }: TheftSeparatorProps) {
  return (
    <div className="theft-separator" role="separator" aria-label={strings.separator(time)}>
      <span className="theft-separator__label">
        <Icon name="key" size="small" />
        {strings.separator(time)}
      </span>
    </div>
  );
}

/** Props of `RecoveryMark`. */
export interface RecoveryMarkProps {
  /**
   * `victim`: before the first message the visitor sent under a ratchet key
   * created after the theft; `peer`: before the first message of the
   * correspondent sent under its own new key.
   */
  readonly kind: 'victim' | 'peer';
  /** Pseudo of the correspondent. */
  readonly peer: string;
  /** Texts. */
  readonly strings: KeyTheftStrings;
}

/**
 * Marker of one of the two moments at which the session heals.
 *
 * @returns A note across the thread.
 */
export function RecoveryMark({ kind, peer, strings }: RecoveryMarkProps) {
  const texts = strings.recovery;
  return (
    <div className={`theft-recovery theft-recovery--${kind}`}>
      <p className="theft-recovery__title">
        <Icon name="retry" size="small" />
        {kind === 'victim' ? texts.victimTitle : texts.peerTitle(peer)}
      </p>
      <p>{kind === 'victim' ? texts.victimText(peer) : texts.peerText(peer)}</p>
    </div>
  );
}
