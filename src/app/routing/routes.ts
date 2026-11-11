/**
 * The addresses of the app and how a path maps to a screen.
 *
 * Exposes the `Route` union, `parseRoute`, the path builders and
 * `createRoomId`. Four screens have an address: the home page (`/`), a room
 * (`/r/<roomId>`), the Chat Control page (`/pourquoi-chat-control`) and the
 * "Data and privacy" page (`/donnees-et-confidentialite`). A
 * room path with a malformed identifier is its own route, so the visitor gets
 * a clear error instead of a room that can never connect. No navigation here:
 * see `router.ts`.
 */
import { encodeBase64Url } from '../../shared/base64url.ts';
import { ROOM_ID_BYTES, ROOM_ID_PATTERN } from '../../shared/limits.ts';

/** Address of the Chat Control page; the one link given in the video. */
export const CHAT_CONTROL_PATH = '/pourquoi-chat-control';

/** Address of the "Data and privacy" page. */
export const PRIVACY_PATH = '/donnees-et-confidentialite';

/** Address of the home page. */
export const HOME_PATH = '/';

/** Prefix of a room address, followed by the room identifier. */
const ROOM_PATH_PREFIX = '/r/';

/** Screen designated by an address. */
export type Route =
  | { readonly name: 'home' }
  | { readonly name: 'room'; readonly roomId: string }
  | { readonly name: 'invalid-room' }
  | { readonly name: 'chat-control' }
  | { readonly name: 'privacy' }
  | { readonly name: 'not-found' };

/**
 * Builds the address of a room.
 *
 * @param roomId - Room identifier in the shared format (22 base64url characters).
 * @returns The path, without origin.
 */
export function roomPath(roomId: string): string {
  return `${ROOM_PATH_PREFIX}${roomId}`;
}

/**
 * Finds the screen of a path. A trailing slash is ignored.
 *
 * @param pathname - `location.pathname`.
 * @returns The route; `invalid-room` for `/r/` followed by anything that is
 *   not a room identifier, `not-found` for any other unknown path.
 */
export function parseRoute(pathname: string): Route {
  const path = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  if (path === HOME_PATH) {
    return { name: 'home' };
  }
  if (path === CHAT_CONTROL_PATH) {
    return { name: 'chat-control' };
  }
  if (path === PRIVACY_PATH) {
    return { name: 'privacy' };
  }
  if (path.startsWith(ROOM_PATH_PREFIX)) {
    const roomId = path.slice(ROOM_PATH_PREFIX.length);
    return ROOM_ID_PATTERN.test(roomId) ? { name: 'room', roomId } : { name: 'invalid-room' };
  }
  return { name: 'not-found' };
}

/**
 * Draws a new room identifier: 128 random bits from the platform generator,
 * in unpadded base64url, the format the relay accepts.
 *
 * @returns A 22-character identifier, unguessable.
 */
export function createRoomId(): string {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(ROOM_ID_BYTES)));
}
