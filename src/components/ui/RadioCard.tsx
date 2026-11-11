/**
 * A native radio button drawn as a selectable card, with a title and a short
 * description: the pseudo choice on the room entry screen.
 *
 * Exposes `RadioCard` and its props. The input stays a real radio (hidden
 * visually, never removed), so arrow keys, form semantics and screen readers
 * behave as for any radio group; the card shows the checked state with an
 * amber frame and a check mark, not with colour alone. Styles in RadioCard.css.
 */
import type { ChangeEvent, ReactNode } from 'react';

import { Icon } from './Icon.tsx';
import './RadioCard.css';

/** Props of `RadioCard`. */
export interface RadioCardProps {
  /** `name` shared by every card of the group. */
  readonly name: string;
  /** Value submitted when this card is checked. */
  readonly value: string;
  /** Whether this card is the checked one. */
  readonly checked: boolean;
  /** Called with the value when the visitor checks this card. */
  readonly onChange: (value: string) => void;
  /** Title of the card, also the accessible name of the radio. */
  readonly title: ReactNode;
  /** Short description under the title, read after the name. */
  readonly description?: ReactNode;
  /** Disables the card; say why in `description`. */
  readonly disabled?: boolean;
}

/**
 * Renders the card around its radio input.
 *
 * @returns A `<label>` holding the radio, the title and the description.
 */
export function RadioCard({
  name,
  value,
  checked,
  onChange,
  title,
  description,
  disabled = false,
}: RadioCardProps) {
  return (
    <label className="radio-card">
      <input
        className="radio-card__input visually-hidden"
        type="radio"
        name={name}
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          onChange(event.target.value);
        }}
      />
      <span className="radio-card__title">{title}</span>
      {description === undefined ? null : (
        <span className="radio-card__description">{description}</span>
      )}
      <Icon name="check" className="radio-card__tick" />
    </label>
  );
}
