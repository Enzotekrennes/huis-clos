/**
 * Labelled single-line text field: visible label, optional help under the
 * field, and an error that replaces nothing and is announced when it appears.
 *
 * Exposes `TextField` and its props. The label can be hidden visually (it
 * stays the accessible name). Help and error are tied to the input through
 * `aria-describedby`; the error sets `aria-invalid` and lives in a live region
 * so a screen reader hears it without moving focus. Styles in Field.css.
 */
import { useId } from 'react';
import type { InputHTMLAttributes, ReactNode, Ref } from 'react';

import './Field.css';

/** Props of `TextField`: native input attributes plus label, help and error. */
export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  /** Visible label (always the accessible name of the input). */
  readonly label: ReactNode;
  /** Hides the label visually; the input keeps it as its accessible name. */
  readonly labelHidden?: boolean;
  /** Help sentence under the field; `undefined` for none. */
  readonly hint?: ReactNode;
  /** Error sentence under the field; `undefined` or `null` when the value is valid. */
  readonly error?: ReactNode;
  /** Element placed right of the input on the same row (a "Copy" button). */
  readonly trailing?: ReactNode;
  /** Reference to the `<input>`, to focus or select it. */
  readonly ref?: Ref<HTMLInputElement>;
}

/**
 * Renders the label, the input (with an optional trailing control), then the
 * help and the error.
 *
 * @returns The field block.
 */
export function TextField({
  label,
  labelHidden = false,
  hint,
  error,
  trailing,
  className,
  ...inputProps
}: TextFieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const hasError = error !== undefined && error !== null && error !== false;
  const describedBy = [hint === undefined ? '' : hintId, hasError ? errorId : '']
    .filter(Boolean)
    .join(' ');

  return (
    <div className="field">
      <label className={labelHidden ? 'visually-hidden' : 'field__label'} htmlFor={id}>
        {label}
      </label>
      <div className="field__row">
        <input
          {...inputProps}
          id={id}
          className={['field__control', className ?? ''].filter(Boolean).join(' ')}
          aria-invalid={hasError || undefined}
          aria-describedby={describedBy === '' ? undefined : describedBy}
        />
        {trailing}
      </div>
      {hint === undefined ? null : (
        <p className="field__hint" id={hintId}>
          {hint}
        </p>
      )}
      <p className="field__error" id={errorId} role="alert">
        {hasError ? error : null}
      </p>
    </div>
  );
}
