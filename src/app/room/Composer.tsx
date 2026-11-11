/**
 * Message field at the bottom of the conversation: `Enter` sends,
 * `Shift + Enter` starts a new line, the size limit is announced and checked
 * before anything is encrypted.
 *
 * Exposes `Composer`, its props, `ComposerDraft` and `EMPTY_DRAFT`. Text,
 * sending state and last error form a draft owned by the caller, one per
 * correspondent: switching correspondent never carries a text to someone
 * else, never lets a waiting message be sent twice, and never loses its
 * failure. Hands the text to `onSend` (the engine encrypts and queues
 * it) and shows the engine's refusal under the field, keeping the text so
 * nothing typed is lost. Without a correspondent the field is disabled and
 * says why; so it is while the relay's daily quota is used up, with the
 * time it comes back ("Sending suspended").
 */
import { useId } from 'react';
import type { KeyboardEvent, Ref, SubmitEvent } from 'react';

import { Button, Icon } from '../../components/ui/index.ts';
import { ConversationError, MAX_MESSAGE_TEXT_BYTES } from '../../features/conversation/index.ts';
import { useLanguage } from '../../features/i18n/index.ts';
import { useStrings } from '../strings.ts';
import { MESSAGE_LIMIT_WARNING_RATIO, messageByteLength } from './room-view.ts';

/** Props of `Composer`. */
export interface ComposerProps {
  /** Pseudo of the correspondent; `null` disables the field. */
  readonly peer: string | null;
  /**
   * Encrypts and queues a message.
   *
   * @param peer - Pseudo of the correspondent.
   * @param text - Text to send, trimmed and within the size limit.
   * @returns Resolves once the message is stored; rejects with the engine's error.
   */
  readonly onSend: (peer: string, text: string) => Promise<unknown>;
  /** Draft of the correspondent shown. */
  readonly draft: ComposerDraft;
  /**
   * Changes the draft of a correspondent.
   *
   * @param peer - Correspondent whose draft changes; a send that completes
   *   after the visitor switched still updates the right one.
   * @param update - Computes the new draft from the current one.
   */
  readonly onDraftChange: (peer: string, update: (current: ComposerDraft) => ComposerDraft) => void;
  /** Reference to the field, so the screen can move focus into it. */
  readonly fieldRef?: Ref<HTMLTextAreaElement>;
  /**
   * When the relay comes back after its daily quota, already worded
   * ("01:00, local time (00:00 UTC)"); while set, sending is suspended and
   * the field says so. `null` otherwise.
   */
  readonly suspendedUntil?: string | null;
}

/** Engine error codes the composer explains with their own sentence. */
const EXPLAINED_ERRORS = [
  'RELAY_OFFLINE',
  'UNKNOWN_PEER',
  'BUNDLE_REQUEST_FAILED',
  'INVALID_BUNDLE',
  'MESSAGE_TOO_LONG',
  'STORAGE_FAILED',
  'INVALID_SENDING_TIME',
] as const;

/** One of the codes of `EXPLAINED_ERRORS`. */
type ExplainedError = (typeof EXPLAINED_ERRORS)[number];

/** What the field holds for one correspondent. */
export interface ComposerDraft {
  /** Text typed and not sent yet. */
  readonly text: string;
  /** Whether a message to this correspondent is being encrypted and stored. */
  readonly sending: boolean;
  /** Why the last send failed, `generic` for an unexplained code; `null` when it did not. */
  readonly error: ExplainedError | 'generic' | null;
}

/** Draft of a correspondent nobody wrote to yet. */
export const EMPTY_DRAFT: ComposerDraft = { text: '', sending: false, error: null };

/**
 * Tells whether an engine error has its own sentence in the dictionary.
 *
 * @param code - Code of the error.
 * @returns Whether `code` is one of `EXPLAINED_ERRORS`.
 */
function isExplained(code: string): code is ExplainedError {
  return (EXPLAINED_ERRORS as readonly string[]).includes(code);
}

/**
 * Renders the field, the send button, the hint and the error line.
 *
 * @returns The composer form.
 */
export function Composer({
  peer,
  onSend,
  draft,
  onDraftChange,
  fieldRef,
  suspendedUntil = null,
}: ComposerProps) {
  const suspended = suspendedUntil !== null;
  const disabled = peer === null || suspended;
  const strings = useStrings().room.composer;
  const number = new Intl.NumberFormat(useLanguage().language);
  const { text, sending } = draft;
  const fieldId = useId();
  const hintId = `${fieldId}-hint`;
  const errorId = `${fieldId}-error`;

  const bytes = messageByteLength(text.trim());
  const tooLong = bytes > MAX_MESSAGE_TEXT_BYTES;
  const showCounter = bytes >= MAX_MESSAGE_TEXT_BYTES * MESSAGE_LIMIT_WARNING_RATIO;
  const max = number.format(MAX_MESSAGE_TEXT_BYTES);
  const sendError = draft.error === null ? null : strings.errors[draft.error];
  const error = tooLong ? strings.tooLong(number.format(bytes), max) : sendError;

  /** Sends the current text when there is something valid to send. */
  async function send(): Promise<void> {
    const message = text.trim();
    if (peer === null || suspended || sending || message === '' || tooLong) {
      return;
    }
    // Bound to this correspondent: the visitor may switch while it waits.
    const recipient = peer;
    onDraftChange(recipient, (current) => ({ ...current, sending: true, error: null }));
    try {
      await onSend(recipient, message);
      // Only clear what was sent: text typed while the first message waited
      // for the correspondent's keys stays in the field.
      onDraftChange(recipient, (current) => ({
        ...current,
        sending: false,
        text: current.text.trim() === message ? '' : current.text,
      }));
    } catch (cause) {
      const code = cause instanceof ConversationError ? cause.code : 'INTERNAL_ERROR';
      onDraftChange(recipient, (current) => ({
        ...current,
        sending: false,
        error: isExplained(code) ? code : 'generic',
      }));
    }
  }

  /**
   * Sends on submit (button or `Enter`).
   *
   * @param event - Form submission.
   */
  function handleSubmit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    void send();
  }

  /**
   * `Enter` sends, `Shift + Enter` inserts a line break; keys typed while an
   * input method composes a character are left alone.
   *
   * @param event - Key pressed in the field.
   */
  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) {
      return;
    }
    event.preventDefault();
    void send();
  }

  return (
    <div className="composer-wrap">
      <form className="composer" onSubmit={handleSubmit}>
        <label className="visually-hidden" htmlFor={fieldId}>
          {peer === null ? strings.labelNoPeer : strings.label(peer)}
        </label>
        <textarea
          ref={fieldRef}
          id={fieldId}
          className="field__control composer__field"
          rows={1}
          value={text}
          disabled={disabled}
          placeholder={
            suspended
              ? strings.suspended
              : peer === null
                ? strings.placeholderNoPeer
                : strings.placeholder(peer)
          }
          aria-describedby={`${hintId} ${errorId}`}
          aria-invalid={error !== null || undefined}
          onChange={(event) => {
            if (peer === null) {
              return;
            }
            const value = event.target.value;
            onDraftChange(peer, (current) => ({ ...current, text: value, error: null }));
          }}
          onKeyDown={handleKeyDown}
        />
        <Button type="submit" variant="primary" icon="send" loading={sending} disabled={disabled}>
          {strings.send}
        </Button>
        <p className="composer__hint" id={hintId}>
          <Icon name={suspended ? 'clock' : 'lock'} size="small" />
          <span>
            {suspendedUntil !== null
              ? strings.suspendedHint(suspendedUntil)
              : peer === null
                ? strings.noPeer
                : strings.hint}
            <span className="visually-hidden">
              {' '}
              {strings.keys} {strings.limit(max)}
            </span>
          </span>
          {showCounter && !tooLong ? (
            <span className="composer__counter">{strings.counter(number.format(bytes), max)}</span>
          ) : null}
        </p>
        <p className="composer__error" id={errorId} role="alert">
          {error}
        </p>
      </form>
    </div>
  );
}
