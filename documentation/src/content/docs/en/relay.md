---
title: The relay
description: The routes of the Worker, the handshake of a connection, the tables of a room, when data is deleted, and the limits the relay enforces.
---

The relay is the server side of the project: one Cloudflare Worker (`worker/index.ts`) and one Durable Object class, `RoomRelay` (`worker/room-relay.ts`). There is one `RoomRelay` instance per room, with its own SQLite database. It uses the WebSocket Hibernation API: an idle room is evicted from memory and its state survives in the database and in each connection's attachment.

For what the relay can and cannot learn, see [What the relay sees](/en/protocol/relay-visibility/).

## Routes

Only `/api/*` and `/ws/*` reach the Worker. Every other path is served as a static file without running any code, and an unknown path gets `index.html`, so client-side addresses such as `/r/<roomId>` survive a reload.

| Route                        | Purpose                               | Answers                                                                                                                                                                                                                        |
| ---------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/health`            | Tells whether the relay is in service | 200 `{"status":"ok"}`; 503 with `quota-exceeded` or `unavailable`; 405 for another method                                                                                                                                      |
| `GET /ws/<roomId>`           | WebSocket of a room                   | 101; 400 for a malformed room identifier; 405; 426 when it is not an upgrade; 403 for a missing or foreign `Origin`; 429 when the room has too many open connections; 503 with the health body when the relay cannot be called |
| Any other path under `/api/` |                                       | 404                                                                                                                                                                                                                            |

Every response built by the Worker or the relay carries the [security headers](/en/architecture/#security-headers), refusals included.

### Who may connect

- **The `Origin` header** must equal the origin of the request, or both must be loopback hosts in local development. Browsers always send it on a WebSocket handshake and scripts cannot forge it, so another website cannot drive the relay through a visitor's browser. It does not stop a non-browser client, which can send any header.
- **The room identifier** is 16 random bytes in base64url, 22 characters. It is drawn in the browser and is the only thing needed to enter a room: whoever has the link is in.
- **The signed challenge** is what protects a pseudo, as described below.

## The handshake of a connection

1. The relay accepts the socket and sends `challenge`, a 32-byte random nonce.
2. The client sends `hello` with its pseudo; the relay answers whether that pseudo is already registered in the room.
3. The client sends `register` (first time) or `auth` (reconnection), with an Ed25519 signature of the challenge by its identity key.
4. The relay answers `registered` or `authenticated`, delivers the envelopes that were waiting, and broadcasts who is present.

The signed message binds a fixed prefix, the room identifier, the pseudo and the nonce, so a signature cannot be replayed in another room or for another pseudo, and the relay cannot make a client sign arbitrary bytes ([`encodeChallengeMessage`](/en/reference/shared/relay-auth/functions/encodechallengemessage/)).

There are no accounts. A pseudo is bound to the first identity key that registers it in the room, and that key is never replaced: another key asking for the same pseudo gets `PSEUDO_TAKEN`. When the same pseudo authenticates on a newer connection, the older one is closed (`SESSION_REPLACED`).

At registration the relay also verifies the signature of the signed prekey. Registering again with the same key writes only what the room lacks and deletes nothing.

## Frames

Every frame is JSON text, validated with a Zod schema shared by both sides (`src/shared/frames.ts`). Binary fields travel as unpadded base64url. Client frames are strict: an unknown field is rejected. Relay frames tolerate unknown fields.

| Client frame                                     | Effect                                                            |
| ------------------------------------------------ | ----------------------------------------------------------------- |
| `hello`                                          | Asks whether a pseudo is registered                               |
| `register`, `auth`                               | Authenticates the connection                                      |
| `prekeys.add`                                    | Adds one-time prekeys to the sender's stock                       |
| `bundle.request`                                 | Gets a participant's bundle; consumes one of its one-time prekeys |
| `identity.request`                               | Gets a participant's identity key; consumes nothing               |
| `envelope.send`                                  | Stores an envelope for a participant                              |
| `envelope.ack`                                   | Acknowledges a delivered envelope, which the relay deletes        |
| `serverview.subscribe`, `serverview.unsubscribe` | Starts or stops the server view on this connection                |

A refused frame is answered with an `error` frame that carries a stable code ([`RelayErrorCode`](/en/reference/shared/frames/type-aliases/relayerrorcode/)). The connection is never closed for an invalid frame.

## Tables

Each room has its own database. Every value in it is public; keys and signatures are stored as unpadded base64url text.

| Table              | Columns                                                                                                                 | Notes                                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `participants`     | `pseudo` (key), `identity_key`, `signed_prekey_id`, `signed_prekey`, `signed_prekey_signature`, `role`, `registered_at` | `role` is `member` or `intruder`; the identity key is never replaced                                      |
| `one_time_prekeys` | `pseudo`, `key_id`, `public_key`                                                                                        | A row is deleted when its key is served                                                                   |
| `envelopes`        | `seq`, `id`, `sender`, `recipient`, `client_id`, `payload`, `received_at`                                               | A row is deleted when the recipient acknowledges it; `(sender, client_id)` is unique while the row exists |
| `room_meta`        | `created_at`, `last_activity_at`, `impersonation_target`                                                                | A single row                                                                                              |

No private key, no plaintext and no network address is stored.

## When data is deleted

- **A one-time prekey**, as soon as it is served in a bundle.
- **An envelope**, as soon as the participant it was delivered to acknowledges it. The relay keeps no trace of it, not even its identifier.
- **The whole room**, 24 hours after its last activity ([`ROOM_INACTIVITY_TTL_MS`](/en/reference/shared/limits/variables/room_inactivity_ttl_ms/)): every table is deleted and every connection is closed with code 4002.

What counts as activity is a frame of an authenticated connection, or the frame that authenticates one. A connection that proved no identity never pushes the purge back, whatever it sends. Activity is written at most once a minute, so the purge can be late by that much.

The purge does not rely on the alarm alone:

- an alarm is set for the deadline, and re-armed if it fires early;
- every connection and every frame that reaches a room whose deadline has passed purges it first, so an expired room is never served;
- an alarm whose handler failed is scheduled again one hour later.

One limit remains: if the daily quota of written rows is exhausted, re-arming the alarm can fail too. An expired room nobody comes back to then keeps its data, without ever serving it, until the next entry or a later alarm succeeds.

## The authentication deadline

A connection has 30 seconds to authenticate ([`UNAUTHENTICATED_CONNECTION_TTL_MS`](/en/reference/shared/limits/variables/unauthenticated_connection_ttl_ms/)). Past it the relay closes it with code 4005, so connections that never prove an identity cannot hold the places of a room. Thirty seconds is twice the time the client itself gives a handshake.

The deadline is checked by a timer, again before the open connections are counted for a newcomer, and again on each frame of such a connection. It bounds how long these connections last, not how often they come back.

## Limits

All values are named constants in `src/shared/limits.ts`, shared by the page and the relay. See the [reference](/en/reference/shared/limits/) for the reasoning behind each one.

| Limit                                   | Value                                    | When exceeded                                      |
| --------------------------------------- | ---------------------------------------- | -------------------------------------------------- |
| Participants per room                   | 3 (Alice, Bob and the optional intruder) | `ROOM_FULL`                                        |
| Open connections per room               | 12                                       | HTTP 429                                           |
| New connections per room                | 12 per 10 s                              | Socket closed with code 4004                       |
| Frame size                              | 16 KiB                                   | `FRAME_TOO_LARGE`                                  |
| Frames per connection                   | 20 per 10 s                              | `RATE_LIMITED`                                     |
| Pending envelopes per room              | 200                                      | `QUEUE_FULL`                                       |
| One-time prekeys per frame              | 100                                      | `INVALID_FRAME`                                    |
| One-time prekeys stored per participant | 100                                      | `PREKEY_LIMIT`                                     |
| Server-view snapshots per connection    | 6 per 60 s                               | `SERVER_VIEW_RATE_LIMITED`, with the delay to wait |
| Time to authenticate                    | 30 s                                     | Socket closed with code 4005                       |
| Inactivity before purge                 | 24 h                                     | Room purged, sockets closed with code 4002         |

Several of these are sized against the free daily quotas of the hosting platform. They keep one frame or one connection from costing hundreds of rows again and again. They slow abuse down; they do not put a quota out of reach: a refused request is still a request, and rooms are free to create.

The page paces itself under the same limits, so an honest client is not refused in the first place.

## Close codes

The relay uses WebSocket close codes because they are the one thing a browser can read when a connection is refused.

| Code | Meaning                                             | What the page does                               |
| ---- | --------------------------------------------------- | ------------------------------------------------ |
| 4001 | The same pseudo authenticated on a newer connection | Stops; does not reconnect by itself              |
| 4002 | The room was purged                                 | Shows "Room expired"                             |
| 4003 | A free daily quota of the platform is used up       | Waits for the daily reset, 00:00 UTC             |
| 4004 | Too many new connections on this room               | Waits for the window to end, then connects again |
| 4005 | The connection did not authenticate in time         | Opens a new connection if it still wants in      |

## When the platform quota runs out

The relay recognises the error of an exhausted free quota by the wording of its message, which the platform does not document: the match is an assumption. When it holds, the relay closes the socket with code 4003 and the health check answers `quota-exceeded` with a `Retry-After` header. When it does not, the failure is treated as any other and the visitor reads a generic "relay unreachable" message, never a wrong "quota reached".

The account's daily limit of Worker requests is a different case: the Worker does not run at all, and the platform answers with its own error page, which the page recognises by its error code.
