/**
 * Public API of the teaching mode: the views built from the engine's
 * educational traces, and the components that show them under each message,
 * at the session opening, at each turn of the Diffie-Hellman ratchet, plus
 * the capricious network that retains and reorders outgoing envelopes.
 *
 * Every value shown comes from a real trace of the engine; the texts come
 * from the app dictionaries through `PedagogyStrings`. The app imports from
 * this file only.
 *
 * @packageDocumentation
 */
import './pedagogy.css';

export {
  CapriciousPanel,
  type CapriciousPanelProps,
  type HeldMessage,
} from './CapriciousPanel.tsx';
export {
  CipherValue,
  LocationTag,
  formatHex,
  type CipherValueProps,
  type LocationTagProps,
  type UnsentReason,
} from './CipherValue.tsx';
export {
  MessageTraceDisclosure,
  type MessageTraceDisclosureProps,
} from './MessageTraceDisclosure.tsx';
export { RatchetTurn, type RatchetTurnProps } from './RatchetTurn.tsx';
export { SessionOpening, type SessionOpeningProps } from './SessionOpening.tsx';
export {
  PEDAGOGY_STORAGE_KEY,
  readPedagogy,
  storePedagogy,
  type PedagogyStorage,
} from './storage.ts';
export type { PedagogyStrings } from './strings.ts';
export {
  ratchetTurnOf,
  viewMessageTrace,
  viewSessionOpening,
  type ExchangeView,
  type HeaderView,
  type MessageKeyView,
  type MessageTraceView,
  type SessionOpeningView,
  type TracedValue,
} from './trace-view.ts';
