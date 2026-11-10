/**
 * Public API of the relay client: a typed transport between one tab and the
 * relay of its room, with signed authentication, validated frames, paced
 * sending, request timeouts and automatic reconnection.
 *
 * No React and no protocol logic here: the conversation engine drives this
 * client, supplies the challenge signature and the public registration
 * material, and deduplicates delivered envelopes on their `id`.
 *
 * @packageDocumentation
 */
export {
  HANDSHAKE_TIMEOUT_MS,
  RECONNECT_BASE_DELAY_MS,
  RECONNECT_JITTER_RATIO,
  RECONNECT_MAX_DELAY_MS,
  REQUEST_TIMEOUT_MS,
  SEND_BUDGET_FRAMES,
  SEND_WINDOW_MS,
} from './constants.ts';
export { createRelayClient, openBrowserSocket, relayUrl, systemClock } from './defaults.ts';
export { RelayClientError } from './errors.ts';
export type { RelayClientErrorCode, RelayClientLocalErrorCode } from './errors.ts';
export { RelayClient } from './relay-client.ts';
export type {
  AcceptedEnvelope,
  DeliveredEnvelope,
  RelayAuthStep,
  RelayClientConfig,
  RelayClientOptions,
  RelayClock,
  RelayCloseReason,
  RelayConnectionState,
  RelayDisconnectCause,
  RelayParticipant,
  RelayRegistration,
  RelaySocket,
  RelaySocketFactory,
  RelaySocketHandlers,
} from './types.ts';
