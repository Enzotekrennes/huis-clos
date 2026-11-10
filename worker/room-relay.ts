/**
 * `RoomRelay` Durable Object: one instance per room, bound as `ROOM_RELAY`.
 *
 * Declared so the binding and its SQLite migration in `wrangler.jsonc` resolve.
 * It holds no state and handles no request yet: routing a request to it fails
 * until the relay protocol is implemented here.
 */
import { DurableObject } from 'cloudflare:workers';

/**
 * Relay of one room. Has no behaviour of its own yet beyond what the
 * `DurableObject` base class provides.
 */
export class RoomRelay extends DurableObject<Env> {}
