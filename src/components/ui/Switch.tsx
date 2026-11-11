/**
 * On/off switch: a native button with `role="switch"`, a track and its
 * visible label ("Pédagogie", "Retenir mes envois").
 *
 * Exposes `Switch` and its props. The state is said by `aria-checked` and
 * shown by the thumb position and the filled amber track, never by colour
 * alone. 44 px high, with rest, hover, visible focus, active and disabled
 * states (Switch.css).
 */
import './Switch.css';

/** Props of `Switch`. */
export interface SwitchProps {
  /** Visible label, also the accessible name. */
  readonly label: string;
  /** Whether the switch is on. */
  readonly checked: boolean;
  /** Called with the new state when the visitor flips it. */
  readonly onChange: (checked: boolean) => void;
  /** Disables the switch; say why next to it. */
  readonly disabled?: boolean;
}

/**
 * Renders the switch.
 *
 * @returns The `<button role="switch">`.
 */
export function Switch({ label, checked, onChange, disabled = false }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      className="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => {
        onChange(!checked);
      }}
    >
      <span className="switch__track" aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}
