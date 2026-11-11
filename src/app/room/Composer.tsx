/**
 * Message field at the bottom of the conversation: `Enter` sends,
 * `Shift + Enter` starts a new line, the size limit is announced and checked
 * before anything is encrypted.
 *
 * Exposes `Composer` and its props. The text is a draft owned by the caller,
 * one per correspondent, so switching correspondent never carries a text to
 * someone else. Hands the text to `onSend` (the engine encrypts and queues
 * it) and shows the engine's refusal under the field, keeping the text so
 * nothing typed is lost. Without a correspondent the field is disabled and
 * says why.
 */
import { useId, useState } from 'react';
import type { SubmitEvent, KeyboardEvent } from 'react';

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
  /** Text in the field: the draft kept for this correspondent by the caller. */
  readonly text: string;
  /**
   * Changes the draft of this correspondent.
   *
   * @param update - Computes the new text from the current one, so a send that
   *   completes later clears only what it sent, in the right draft.
   */
  readonly onTextChange: (update: (current: string) => string) => void;
}

/** Engine error codes the composer explains with their own sentence. */
const EXPLAINED_ERRORS = [
  'RELAY_OFFLINE',
  'UNKNOWN_PEER',
  'BUNDLE_REQUEST_FAILED',
  'INVALID_BUNDLE',
  'MESSAGE_TOO_LONG',
  'STORAGE_FAILED',
] as const;

/** One of the codes of `EXPLAINED_ERRORS`. */
type ExplainedError = (typeof EXPLAINED_ERRORS)[number];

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
export function Composer({ peer, onSend, text, onTextChange }: ComposerProps) {
  const strings = useStrings().room.composer;
  const number = new Intl.NumberFormat(useLanguage().language);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const fieldId = useId();
  const hintId = `${fieldId}-hint`;
  const errorId = `${fieldId}-error`;

  const bytes = messageByteLength(text.trim());
  const tooLong = bytes > MAX_MESSAGE_TEXT_BYTES;
  const showCounter = bytes >= MAX_MESSAGE_TEXT_BYTES * MESSAGE_LIMIT_WARNING_RATIO;
  const max = number.format(MAX_MESSAGE_TEXT_BYTES);
  const error = tooLong ? strings.tooLong(number.format(bytes), max) : sendError;

  /** Sends the current text when there is something valid to send. */
  async function send(): Promise<void> {
    const message = text.trim();
    if (peer === null || sending || message === '' || tooLong) {
      return;
    }
    setSending(true);
    setSendError(null);
    try {
      await onSend(peer, message);
      // Only clear what was sent: text typed while the first message waited
      // for the correspondent's keys stays in the field.
      onTextChange((current) => (current.trim() === message ? '' : current));
    } catch (cause) {
      const code = cause instanceof ConversationError ? cause.code : 'INTERNAL_ERROR';
      setSendError(isExplained(code) ? strings.errors[code] : strings.errors.generic);
    } finally {
      setSending(false);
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
          id={fieldId}
          className="field__control composer__field"
          rows={1}
          value={text}
          disabled={peer === null}
          placeholder={peer === null ? strings.placeholderNoPeer : strings.placeholder(peer)}
          aria-describedby={`${hintId} ${errorId}`}
          aria-invalid={error !== null || undefined}
          onChange={(event) => {
            const value = event.target.value;
            onTextChange(() => value);
            setSendError(null);
          }}
          onKeyDown={handleKeyDown}
        />
        <Button
          type="submit"
          variant="primary"
          icon="send"
          loading={sending}
          disabled={peer === null}
        >
          {strings.send}
        </Button>
        <p className="composer__hint" id={hintId}>
          <Icon name="lock" size="small" />
          <span>
            {peer === null ? strings.noPeer : strings.hint}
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
