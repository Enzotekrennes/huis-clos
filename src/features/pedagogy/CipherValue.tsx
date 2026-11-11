/**
 * One encrypted or derived value of the teaching mode: its name, where it
 * lives (tab or relay), and the bytes in monospace, grouped by four
 * hexadecimal characters, with a copy button. A public value of a message
 * that has not left the tab yet (held by the capricious network, or waiting
 * for the relay) says so instead of "Sent to the relay".
 *
 * Exposes `CipherValue`, its props, `LocationTag` and `formatHex`. A long
 * value is cut in the middle with its full form one click away; a secret
 * erased after a reload says so instead of an empty box. Screen readers hear
 * a summary (name, size, first characters) rather than every character.
 */
import { useState } from 'react';

import { Icon } from '../../components/ui/index.ts';
import type { PedagogyStrings } from './strings.ts';
import type { TracedValue } from './trace-view.ts';

/**
 * Hexadecimal characters shown on each side of a cut value: 16 bytes at the
 * start and 8 at the end are enough to recognise a value between two views.
 */
const CUT_HEAD = 32;
const CUT_TAIL = 16;

/** Values longer than this many characters are cut in the middle. */
const CUT_THRESHOLD = 96;

/** Hexadecimal characters per displayed group, as in the mock-ups. */
const GROUP = 4;

/** Characters per byte in hexadecimal. */
const HEX_PER_BYTE = 2;

/**
 * Splits hexadecimal text in groups of four characters.
 *
 * @param hex - Lowercase hexadecimal text.
 * @returns The groups joined by spaces.
 */
export function formatHex(hex: string): string {
  return (hex.match(new RegExp(`.{1,${String(GROUP)}}`, 'g')) ?? []).join(' ');
}

/**
 * Why a value meant for the relay has not reached it yet: `held` by the
 * capricious network, or `pending` until the connection allows it to leave.
 */
export type UnsentReason = 'held' | 'pending';

/** Props of `LocationTag`. */
export interface LocationTagProps {
  /** Whether the value is a secret of the tab or goes to the relay. */
  readonly secret: boolean;
  /**
   * For a value that goes to the relay: why it has not left the tab yet;
   * `null` once it was sent. Ignored for a secret, which never leaves.
   */
  readonly unsent?: UnsentReason | null;
  /** Texts of the teaching mode. */
  readonly strings: PedagogyStrings;
}

/**
 * Tag that says where a value lives, with an icon and a text.
 *
 * @returns The tag.
 */
export function LocationTag({ secret, unsent = null, strings }: LocationTagProps) {
  if (secret) {
    return (
      <span className="location-tag location-tag--secret">
        <Icon name="lock" size="small" />
        {strings.locations.secret}
      </span>
    );
  }
  return (
    <span className="location-tag location-tag--relay">
      <Icon name={unsent === null ? 'server' : 'clock'} size="small" />
      {unsent === null ? strings.locations.relay : strings.locations[unsent]}
    </span>
  );
}

/** Props of `CipherValue`. */
export interface CipherValueProps {
  /** Name of the value ("Clé de chaîne d'envoi n°0"). */
  readonly label: string;
  /** The value and where it lives. */
  readonly value: TracedValue;
  /** Why a value meant for the relay has not left the tab yet; `null` once sent. */
  readonly unsent?: UnsentReason | null;
  /** Formats a number for the language. */
  readonly formatNumber: (value: number) => string;
  /** Texts of the teaching mode. */
  readonly strings: PedagogyStrings;
}

/**
 * Renders the value with its name, location tag and copy button.
 *
 * @returns The value block.
 * @remarks Writes to the clipboard when the visitor asks.
 */
export function CipherValue({
  label,
  value,
  unsent = null,
  formatNumber,
  strings,
}: CipherValueProps) {
  const [copied, setCopied] = useState(false);
  const hex = value.hex;

  /** Copies the full hexadecimal value. */
  async function copy(): Promise<void> {
    if (hex === null) {
      return;
    }
    try {
      await navigator.clipboard.writeText(hex);
      setCopied(true);
    } catch (error) {
      // The value stays selectable on screen; nothing else to do.
      console.warn('Copying a trace value to the clipboard was refused.', error);
    }
  }

  return (
    <div className="cipher-value">
      <div className="cipher-value__head">
        <span className="cipher-value__label">{label}</span>
        <LocationTag secret={value.secret} unsent={unsent} strings={strings} />
        {hex === null ? null : (
          <button
            type="button"
            className="cipher-value__copy"
            aria-label={strings.copy(label)}
            onClick={() => {
              void copy();
            }}
          >
            <Icon name={copied ? 'check' : 'copy'} size="small" />
          </button>
        )}
      </div>
      {hex === null ? (
        <p className="cipher-value__erased">{strings.erased}</p>
      ) : (
        <CipherBytes label={label} hex={hex} formatNumber={formatNumber} strings={strings} />
      )}
      <span className="visually-hidden" role="status">
        {copied ? strings.copied : null}
      </span>
    </div>
  );
}

/** Props of `CipherBytes`. */
interface CipherBytesProps {
  /** Name of the value, for the spoken summary. */
  readonly label: string;
  /** Hexadecimal value. */
  readonly hex: string;
  /** Formats a number for the language. */
  readonly formatNumber: (value: number) => string;
  /** Texts of the teaching mode. */
  readonly strings: PedagogyStrings;
}

/**
 * The bytes themselves: whole when short, cut in the middle when long.
 *
 * @returns The monospace block.
 */
function CipherBytes({ label, hex, formatNumber, strings }: CipherBytesProps) {
  const summary = strings.describe(
    label,
    formatNumber(hex.length / HEX_PER_BYTE),
    hex.slice(0, GROUP),
  );
  if (hex.length <= CUT_THRESHOLD) {
    return (
      <p className="cipher-value__bytes">
        <span className="visually-hidden">{summary}</span>
        <span aria-hidden="true">{formatHex(hex)}</span>
      </p>
    );
  }
  return (
    <details className="cipher-value__long">
      <summary className="cipher-value__bytes">
        <span className="visually-hidden">{summary}</span>
        <span aria-hidden="true">
          {formatHex(hex.slice(0, CUT_HEAD))} … {formatHex(hex.slice(-CUT_TAIL))}
        </span>
        <span className="cipher-value__more">{strings.showFull}</span>
      </summary>
      <p className="cipher-value__bytes" aria-hidden="true">
        {formatHex(hex)}
      </p>
    </details>
  );
}
