/**
 * Serialisation and validation of the frames the client exchanges with the
 * relay, against the shared Zod schemas.
 *
 * Exposes `encodeClientFrame` (outgoing: size and schema checked before
 * anything is sent) and `decodeRelayFrame` (incoming: nothing reaches the
 * client unless it matches a relay schema).
 */
import {
  type ClientFrame,
  clientFrameSchema,
  type RelayFrame,
  relayFrameSchema,
} from '../../shared/frames.ts';
import { MAX_FRAME_BYTES } from '../../shared/limits.ts';
import { RelayClientError } from './errors.ts';

/**
 * Serialises an outgoing frame after checking it locally.
 *
 * The size is checked first, so an oversized payload is reported as too
 * large rather than as a schema mismatch.
 *
 * @param frame - Frame to send.
 * @returns The JSON text, or the error to report: `OUTGOING_FRAME_TOO_LARGE`
 *   when the UTF-8 text exceeds `MAX_FRAME_BYTES`, `OUTGOING_FRAME_INVALID`
 *   when the frame does not match the shared client schema.
 */
export function encodeClientFrame(
  frame: ClientFrame,
): { ok: true; data: string } | { ok: false; error: RelayClientError } {
  const data = JSON.stringify(frame);
  if (new TextEncoder().encode(data).byteLength > MAX_FRAME_BYTES) {
    return {
      ok: false,
      error: new RelayClientError(
        'OUTGOING_FRAME_TOO_LARGE',
        `The "${frame.type}" frame exceeds ${String(MAX_FRAME_BYTES)} bytes; nothing was sent.`,
      ),
    };
  }
  if (!clientFrameSchema.safeParse(frame).success) {
    return {
      ok: false,
      error: new RelayClientError(
        'OUTGOING_FRAME_INVALID',
        `The "${frame.type}" frame does not match the shared schema; check pseudos, identifiers and key encodings. Nothing was sent.`,
      ),
    };
  }
  return { ok: true, data };
}

/**
 * Parses and validates an incoming message as a relay frame.
 *
 * @param data - Raw message received on the socket.
 * @returns The validated frame (unknown fields removed), or `null` when the
 *   message is not text, not JSON, or matches no relay schema.
 */
export function decodeRelayFrame(data: unknown): RelayFrame | null {
  if (typeof data !== 'string') {
    return null;
  }
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    // Not JSON: same outcome as a frame matching no schema.
    return null;
  }
  const parsed = relayFrameSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}
