/**
 * The interface's only button, in five variants: `primary` (amber fill, one
 * per screen), `secondary` (outlined), `ghost` (amber text), `danger`
 * (outlined in the error colour) and `icon` (square, accessible name required).
 *
 * Exposes `Button`, its props and `buttonClassName`, which lets a link look
 * like a button without becoming one. Every variant is 44 px high and has its
 * rest, hover, visible focus, active, disabled and loading states (styles in
 * Button.css). A loading button keeps its label, shows a spinner on the right,
 * sets `aria-busy` and ignores clicks while staying focusable.
 */
import type { ButtonHTMLAttributes, MouseEvent, Ref } from 'react';

import { Icon, type IconName } from './Icon.tsx';
import './Button.css';

/** Visual variant of a button. */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'icon';

/** Options shared by `Button` and `buttonClassName`. */
export interface ButtonLook {
  /** Visual variant; `secondary` by default. */
  readonly variant?: ButtonVariant;
  /** Whether the button spans the width of its container. */
  readonly block?: boolean;
}

/** Props of `Button`: the native button attributes plus the look and states. */
export interface ButtonProps extends ButtonLook, ButtonHTMLAttributes<HTMLButtonElement> {
  /** Icon drawn before the label (or alone, for the `icon` variant). */
  readonly icon?: IconName;
  /**
   * Shows the loading state: label kept, spinner on the right, `aria-busy`,
   * clicks ignored. The button stays focusable so focus is not lost.
   */
  readonly loading?: boolean;
  /** Reference to the `<button>` element, to move focus to it. */
  readonly ref?: Ref<HTMLButtonElement>;
}

/**
 * Class names that give an element the look of a button.
 *
 * @param look - Variant and width.
 * @returns The class list, for a `<button>` or an `<a>`.
 */
export function buttonClassName(look: ButtonLook): string {
  const { variant = 'secondary', block = false } = look;
  return ['button', `button--${variant}`, block ? 'button--block' : ''].filter(Boolean).join(' ');
}

/**
 * Renders a native `<button>` (type `button` unless told otherwise).
 *
 * @returns The button element.
 */
export function Button({
  variant = 'secondary',
  block = false,
  icon,
  loading = false,
  className,
  type = 'button',
  children,
  onClick,
  ...rest
}: ButtonProps) {
  const classes = [buttonClassName({ variant, block }), className ?? ''].filter(Boolean).join(' ');

  /**
   * Swallows clicks while loading, so a slow action is not started twice.
   *
   * @param event - The click.
   */
  function handleClick(event: MouseEvent<HTMLButtonElement>): void {
    if (loading) {
      event.preventDefault();
      return;
    }
    onClick?.(event);
  }

  return (
    <button
      {...rest}
      type={type}
      className={classes}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={handleClick}
    >
      {icon === undefined ? null : <Icon name={icon} />}
      {children}
      {loading ? <span className="button__spinner" aria-hidden="true" /> : null}
    </button>
  );
}
