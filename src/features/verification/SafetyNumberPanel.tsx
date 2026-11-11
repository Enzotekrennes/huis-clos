/**
 * Content of the verification panel for one correspondent: the safety
 * number in 12 groups of 5 digits, the status, what to compare and with
 * whom, and the actions that record the visitor's conclusion.
 *
 * Exposes `SafetyNumberPanel`, its props, `PanelNotice` and the
 * `VerificationStrings` the dictionaries implement. Presentation only: the
 * caller owns the verification store, calls it from the callbacks, and
 * places this content in a side panel or a full-screen dialog. Four states:
 * - not verified: the number, the instruction, "Identical: mark as
 *   verified" and "They differ";
 * - verified: the number and how to withdraw it;
 * - they differ (the visitor's report): what it means, why, and what to do;
 * - key changed since verification: the confirmed number and the new one
 *   side by side, and the steps to follow.
 * Before any session the number comes from the key the relay announces; it
 * can be compared, not marked, and the panel says so. While no number is
 * shown and one is on its way (keys loading, relay lookup), the panel is
 * marked `aria-busy`. Styles in verification.css.
 */
import { useEffect, useId, useRef } from 'react';

import { Button, Icon } from '../../components/ui/index.ts';
import type { SafetyNumber } from '../../protocol/fingerprint/index.ts';
import type { CorrespondentVerification } from './types.ts';
import { VerificationBadge, type VerificationDisplay } from './VerificationBadge.tsx';
import './verification.css';

/** Texts of the verification interface. */
export interface VerificationStrings {
  /** Title of the panel ("Safety number with Bob"). */
  readonly title: (peer: string) => string;
  /** Accessible name of the 60 digits. */
  readonly numberLabel: string;
  /** Status in words, as the header and the panel show it. */
  readonly status: Readonly<Record<VerificationDisplay, string>>;
  /** Header button: status, then what it opens, for screen readers. */
  readonly open: (peer: string, status: string) => string;
  /** Item of the "More" menu below 640 px, beside the status. */
  readonly menuItem: string;
  /** Closes the side panel or the dialog. */
  readonly close: string;
  /** What to do to compare the number. */
  readonly instruction: (peer: string) => string;
  /** Number computed from the key the relay announces, before any session. */
  readonly preview: (peer: string) => string;
  /** Why "mark as verified" waits for a session. */
  readonly needsSession: string;
  /** The key is being asked of the relay. */
  readonly lookingUp: (peer: string) => string;
  /** The relay did not answer the lookup. */
  readonly lookupFailed: string;
  /** The relay does not know the pseudo. */
  readonly notRegistered: (peer: string) => string;
  /** The local keys are not loaded yet. */
  readonly waitingForKeys: string;
  /** Retries the lookup. */
  readonly retry: string;
  /** Verified: what the status means and when it ends. */
  readonly verifiedText: (peer: string) => string;
  /** Actions. */
  readonly actions: {
    readonly markVerified: string;
    readonly markNewVerified: string;
    readonly theyDiffer: string;
    readonly compareAgain: string;
    readonly unverify: string;
  };
  /** The visitor's report that the numbers differ. */
  readonly mismatch: {
    readonly title: string;
    readonly text: (peer: string) => string;
    readonly why: string;
    readonly whyText: string;
  };
  /** The key of a verified correspondent changed. */
  readonly keyChanged: {
    readonly title: (peer: string) => string;
    readonly text: (peer: string) => string;
    readonly previous: string;
    readonly current: string;
    readonly steps: (peer: string) => readonly string[];
    /** Alert in the conversation: what happened, in one sentence. */
    readonly banner: (peer: string) => string;
    /** Action of that alert: opens the panel on the new number. */
    readonly compare: string;
  };
  /** Outcome of an action, said under the actions. */
  readonly notices: Readonly<Record<PanelNotice, string>>;
}

/**
 * What the last action came to when it did not simply succeed.
 *
 * - `key-replaced`: the key changed while the visitor compared; nothing was
 *   recorded.
 * - `no-session`: no session yet, nothing to mark.
 * - `failed`: the engine refused (storage, closed engine).
 */
export type PanelNotice = 'key-replaced' | 'no-session' | 'failed';

/** Props of `SafetyNumberPanel`. */
export interface SafetyNumberPanelProps {
  /** Entry of the correspondent in the verification store. */
  readonly entry: CorrespondentVerification;
  /** Status to show: the store's, or `mismatch` after the visitor's report. */
  readonly display: VerificationDisplay;
  /** Action in progress, which disables the buttons; `null` when idle. */
  readonly pending: 'mark' | 'unmark' | null;
  /** Outcome of the last action to say; `null` when there is nothing to say. */
  readonly notice: PanelNotice | null;
  /** Records the number shown as identical on both sides. */
  readonly onMarkVerified: () => void;
  /** Records that the numbers differ. */
  readonly onReportMismatch: () => void;
  /** Forgets the "they differ" report, to compare again. */
  readonly onCompareAgain: () => void;
  /** Withdraws the verification. */
  readonly onUnverify: () => void;
  /** Asks the relay again for the key of a correspondent without a session. */
  readonly onRetryLookUp: () => void;
  /** Texts. */
  readonly strings: VerificationStrings;
}

/** Props of `NumberGrid`. */
interface NumberGridProps {
  /** Number to show. */
  readonly number: SafetyNumber;
  /** Accessible name. */
  readonly label: string;
  /** Smaller digits, for two numbers side by side. */
  readonly compact?: boolean;
}

/**
 * Shows 60 digits as 12 groups of 5, four per row from 360 px of width.
 *
 * @returns A paragraph of groups separated by spaces, so it reads and
 *   copies as "37104 88213 …".
 */
function NumberGrid({ number, label, compact = false }: NumberGridProps) {
  return (
    <p className={`safety-number${compact ? ' safety-number--compact' : ''}`} aria-label={label}>
      {number.groups.map((group, index) => (
        // Groups may repeat; their position is their identity.
        <span key={index} className="safety-number__group">
          {group}
          {index < number.groups.length - 1 ? ' ' : null}
        </span>
      ))}
    </p>
  );
}

/**
 * Renders the panel content for one correspondent.
 *
 * @returns The status line, the number, the explanation and the actions.
 */
export function SafetyNumberPanel({
  entry,
  display,
  pending,
  notice,
  onMarkVerified,
  onReportMismatch,
  onCompareAgain,
  onUnverify,
  onRetryLookUp,
  strings,
}: SafetyNumberPanelProps) {
  const { peer } = entry;
  const busy = pending !== null;
  const hasSession = entry.keySource === 'session';
  // No number yet, and one is on its way (keys loading, or the relay asked for
  // the correspondent's key): the panel is still filling in. A failed or
  // impossible lookup is an answer, not a wait.
  const settling =
    entry.safetyNumber === null && (entry.lookup === 'idle' || entry.lookup === 'pending');
  const needsSessionId = useId();
  const statusRef = useRef<HTMLDivElement>(null);

  // A status change removes the button that caused it ("mark as verified",
  // "they differ"): focus would fall back to the page. Bring it to the new
  // status instead, which is then read first.
  useEffect(() => {
    const panel = statusRef.current?.parentElement;
    if (panel !== null && panel !== undefined && !panel.contains(document.activeElement)) {
      const lost = document.activeElement === null || document.activeElement === document.body;
      if (lost) {
        statusRef.current?.focus();
      }
    }
  }, [display]);

  return (
    <div className="verify" aria-busy={settling || undefined}>
      <div className="verify__status" ref={statusRef} tabIndex={-1}>
        <VerificationBadge display={display} label={strings.status[display]} />
      </div>
      {renderNumber()}
      {renderState()}
      <p className="verify__notice" role="status">
        {notice === null ? null : strings.notices[notice]}
      </p>
    </div>
  );

  /**
   * The number, or why it is not there yet.
   *
   * @returns The grid with its source note, or a waiting or failure line.
   */
  function renderNumber() {
    if (display === 'key-changed' && entry.verifiedSafetyNumber !== null) {
      // Both numbers are shown in the key-changed block.
      return null;
    }
    if (entry.safetyNumber !== null) {
      return (
        <>
          <NumberGrid number={entry.safetyNumber} label={strings.numberLabel} />
          {hasSession ? null : <p className="verify__note">{strings.preview(peer)}</p>}
        </>
      );
    }
    switch (entry.lookup) {
      case 'pending':
        return <p className="verify__note">{strings.lookingUp(peer)}</p>;
      case 'failed':
        return (
          <div className="verify__problem">
            <p>
              <Icon name="alert" size="small" />
              {strings.lookupFailed}
            </p>
            <Button icon="retry" onClick={onRetryLookUp}>
              {strings.retry}
            </Button>
          </div>
        );
      case 'not-registered':
        return <p className="verify__note">{strings.notRegistered(peer)}</p>;
      case 'idle':
        return <p className="verify__note">{strings.waitingForKeys}</p>;
    }
  }

  /**
   * The explanation and the actions of the current status.
   *
   * @returns The block of the status.
   */
  function renderState() {
    if (entry.safetyNumber === null) {
      return null;
    }
    switch (display) {
      case 'mismatch':
        return (
          <>
            <div className="verify__alert">
              <Icon name="alert" />
              <div>
                <p className="verify__alert-title">{strings.mismatch.title}</p>
                <p>{strings.mismatch.text(peer)}</p>
              </div>
            </div>
            <details className="verify__why">
              <summary>{strings.mismatch.why}</summary>
              <p>{strings.mismatch.whyText}</p>
            </details>
            <div className="verify__actions">
              <Button onClick={onCompareAgain}>{strings.actions.compareAgain}</Button>
            </div>
          </>
        );
      case 'verified':
        return (
          <>
            <p className="verify__text">{strings.verifiedText(peer)}</p>
            <div className="verify__actions">
              <Button loading={pending === 'unmark'} disabled={busy} onClick={onUnverify}>
                {strings.actions.unverify}
              </Button>
            </div>
          </>
        );
      case 'key-changed':
        return (
          <>
            <div className="verify__alert">
              <Icon name="alert" />
              <div>
                <p className="verify__alert-title">{strings.keyChanged.title(peer)}</p>
                <p>{strings.keyChanged.text(peer)}</p>
              </div>
            </div>
            <div className="verify__compare">
              {entry.verifiedSafetyNumber === null ? null : (
                <div className="verify__compare-item">
                  <p className="verify__overline">{strings.keyChanged.previous}</p>
                  <NumberGrid
                    number={entry.verifiedSafetyNumber}
                    label={strings.keyChanged.previous}
                    compact
                  />
                </div>
              )}
              <div className="verify__compare-item">
                <p className="verify__overline">{strings.keyChanged.current}</p>
                <NumberGrid
                  number={entry.safetyNumber}
                  label={strings.keyChanged.current}
                  compact
                />
              </div>
            </div>
            <ol className="verify__steps">
              {strings.keyChanged.steps(peer).map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <div className="verify__actions">
              <Button
                variant="primary"
                icon="check"
                loading={pending === 'mark'}
                disabled={busy}
                onClick={onMarkVerified}
              >
                {strings.actions.markNewVerified}
              </Button>
              <Button disabled={busy} onClick={onReportMismatch}>
                {strings.actions.theyDiffer}
              </Button>
              <Button
                variant="ghost"
                loading={pending === 'unmark'}
                disabled={busy}
                onClick={onUnverify}
              >
                {strings.actions.unverify}
              </Button>
            </div>
          </>
        );
      case 'unverified':
        return (
          <>
            <p className="verify__text">{strings.instruction(peer)}</p>
            <div className="verify__actions">
              <Button
                variant="primary"
                icon="check"
                loading={pending === 'mark'}
                disabled={busy || !hasSession}
                aria-describedby={hasSession ? undefined : needsSessionId}
                onClick={onMarkVerified}
              >
                {strings.actions.markVerified}
              </Button>
              <Button disabled={busy} onClick={onReportMismatch}>
                {strings.actions.theyDiffer}
              </Button>
            </div>
            {hasSession ? null : (
              <p className="verify__note" id={needsSessionId}>
                {strings.needsSession}
              </p>
            )}
          </>
        );
    }
  }
}
