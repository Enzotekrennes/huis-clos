/**
 * Public API of the relay client: a typed transport between one tab and the
 * relay of its room, with signed authentication, validated frames, paced
 * sending, request timeouts, and a bounded automatic reconnection that says
 * what it could establish about an outage (daily quota used up, relay
 * unreachable, or unknown).
 *
 * No React and no protocol logic here: the conversation engine drives this
 * client, supplies the challenge signature and the public registration
 * material, and deduplicates delivered envelopes on their `id`.
 *
 * @packageDocumentation
 */
export {
  HANDSHAKE_TIMEOUT_MS,
  HEALTH_TIMEOUT_MS,
  MAX_RECONNECT_ATTEMPTS,
  QUOTA_RESUME_MARGIN_MS,
  RECONNECT_BASE_DELAY_MS,
  RECONNECT_JITTER_RATIO,
  RECONNECT_MAX_DELAY_MS,
  REQUEST_TIMEOUT_MS,
  SEND_BUDGET_FRAMES,
  SEND_WINDOW_MS,
} from './constants.ts';
export {
  browserHealthFetch,
  browserWakeSource,
  createRelayClient,
  openBrowserSocket,
  relayUrl,
  systemClock,
} from './defaults.ts';
export { RelayClientError } from './errors.ts';
export type { RelayClientErrorCode, RelayClientLocalErrorCode } from './errors.ts';
export { classifyHealthResponse, relayHealthUrl } from './health.ts';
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
  RelayHealthFetch,
  RelayHealthResponse,
  RelayOutageDiagnosis,
  RelayParticipant,
  RelayRegistration,
  RelaySocket,
  RelaySocketFactory,
  RelaySocketHandlers,
  RelayWakeSource,
} from './types.ts';
