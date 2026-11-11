/**
 * Compact verification status of one conversation: an icon whose shape
 * differs for each status, and the status in words. Colour only repeats
 * what the icon and the words already say.
 *
 * Exposes `VerificationBadge`, its props, the `VerificationDisplay` union and
 * `displayOf`, which adds the visitor's "they differ" report to the store's
 * status. Styles in verification.css.
 */
import { Icon, type IconName } from '../../components/ui/index.ts';
import type { CorrespondentVerification, VerificationStatus } from './types.ts';
import './verification.css';

/**
 * What the interface shows for a conversation: the store's status, or
 * `mismatch` once the visitor compared the number shown and said it differs
 * from the correspondent's. The store cannot know the latter: only the
 * visitor sees both tabs.
 */
export type VerificationDisplay = VerificationStatus | 'mismatch';

/** Icon of each status; four different shapes. */
const ICONS: Readonly<Record<VerificationDisplay, IconName>> = {
  unverified: 'shield',
  verified: 'shield-check',
  'key-changed': 'alert',
  mismatch: 'shield-x',
};

/**
 * Combines the store's status with the visitor's report.
 *
 * @param entry - Entry of the correspondent in the verification store.
 * @param reportedDigits - Digits of the number the visitor said differs, or
 *   `undefined` when no report was made. A report only holds for the number
 *   it was made on: once the key, hence the number, changes, it is ignored.
 * @returns `mismatch` when the report matches the number shown, the store's
 *   status otherwise.
 */
export function displayOf(
  entry: CorrespondentVerification,
  reportedDigits: string | undefined,
): VerificationDisplay {
  if (
    reportedDigits !== undefined &&
    entry.safetyNumber !== null &&
    entry.safetyNumber.digits === reportedDigits
  ) {
    return 'mismatch';
  }
  return entry.status;
}

/** Props of `VerificationBadge`. */
export interface VerificationBadgeProps {
  /** Status to show. */
  readonly display: VerificationDisplay;
  /** The status in words ("Not verified"), always visible. */
  readonly label: string;
}

/**
 * Renders the status pill.
 *
 * @returns A `span` with the icon and the words.
 */
export function VerificationBadge({ display, label }: VerificationBadgeProps) {
  return (
    <span className={`verify-badge verify-badge--${display}`}>
      <Icon name={ICONS[display]} size="small" />
      <span>{label}</span>
    </span>
  );
}
