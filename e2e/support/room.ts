/**
 * Helpers shared by the end-to-end specs: opening browser contexts, creating
 * and entering rooms, sending messages, recording WebSocket traffic,
 * searching that traffic for a plaintext, and reading the key store of a tab.
 *
 * Exposes the `test` object (Playwright's, extended with a `newBrowser`
 * fixture that closes every context it opened), and plain functions that act
 * on a `Page`. Selectors use roles, accessible names and the visible French
 * texts a visitor sees; the only class selectors target the message list,
 * which has no other handle.
 */
import {
  test as base,
  expect,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';

import { encodeBase64Url } from '../../src/shared/base64url.ts';
import { withoutOpaqueTokens } from './language.ts';

export { expect };

/** Shape of a room URL path: `/r/` and a 22-character identifier. */
const ROOM_PATH = /\/r\/([A-Za-z0-9_-]{22})$/;

/** Text the status region shows once the tab is authenticated on the relay. */
const CONNECTED_TEXT = 'Connecté au relais.';

/** Pseudos offered as cards on the join form. */
const CARD_PSEUDOS = ['Alice', 'Bob'] as const;

/** Opens an isolated browser context: separate storage, the equivalent of another browser profile. */
export type NewContext = () => Promise<BrowserContext>;

/** Fixtures added to Playwright's `test`. */
interface Fixtures {
  /** Opens an isolated context in French; closed automatically after the test. */
  readonly newContext: NewContext;
}

/** Playwright's `test`, with a `newContext` fixture. */
export const test = base.extend<Fixtures>({
  newContext: async ({ browser, baseURL }, use) => {
    const opened: BrowserContext[] = [];
    await use(async () => {
      const context = await openContext(browser, baseURL);
      opened.push(context);
      return context;
    });
    for (const context of opened) {
      await context.close();
    }
  },
});

/**
 * Opens a fresh browser context, the equivalent of a separate browser profile.
 *
 * @param browser - Playwright browser.
 * @param baseURL - Origin the app is served on.
 * @returns A new context in French, with its own IndexedDB and storage.
 */
async function openContext(browser: Browser, baseURL: string | undefined): Promise<BrowserContext> {
  return browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    locale: 'fr-FR',
  });
}

/** One frame seen on the room WebSocket of a tab. */
export interface WireFrame {
  /** `sent` by the page to the relay, `received` from the relay. */
  readonly direction: 'sent' | 'received';
  /** Raw text of the frame. */
  readonly text: string;
  /** Parsed JSON object, `null` when the text is not a JSON object. */
  readonly json: Record<string, unknown> | null;
}

/** Live record of the frames a tab exchanged with the relay. */
export interface WireLog {
  /** Frames in the order they were seen. */
  readonly frames: WireFrame[];
}

/**
 * Starts recording the WebSocket frames of a page, from now on.
 *
 * @param page - Tab to observe; call before it opens the room.
 * @returns A log that fills while the tab runs.
 */
export function recordWire(page: Page): WireLog {
  const log: WireLog = { frames: [] };
  page.on('websocket', (socket) => {
    const add = (direction: WireFrame['direction'], payload: string | Buffer): void => {
      const text = typeof payload === 'string' ? payload : payload.toString('utf8');
      log.frames.push({ direction, text, json: parseObject(text) });
    };
    socket.on('framesent', (event) => {
      add('sent', event.payload);
    });
    socket.on('framereceived', (event) => {
      add('received', event.payload);
    });
  });
  return log;
}

/**
 * Parses a JSON object, leniently.
 *
 * @param text - Candidate JSON text.
 * @returns The object, or `null` when the text is not a JSON object.
 */
function parseObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Lists the frames of one direction and type.
 *
 * @param log - Recorded traffic.
 * @param direction - Who sent the frames.
 * @param type - Value of the frame's `type` field.
 * @returns The matching frames' parsed objects, oldest first.
 */
export function framesOf(
  log: WireLog,
  direction: WireFrame['direction'],
  type: string,
): Record<string, unknown>[] {
  return log.frames.flatMap((frame) =>
    frame.direction === direction && frame.json?.type === type ? [frame.json] : [],
  );
}

/**
 * Length, in bytes, of the pieces of a plaintext searched for in the
 * traffic. Long enough that random bytes (keys, ciphertexts) never hold one
 * by chance, about one chance in 2^96 per position, and short enough that
 * part of a message is caught as well as the whole of it.
 */
const PLAINTEXT_FRAGMENT_BYTES = 12;

/**
 * Collects every string of a JSON value, property names included.
 *
 * @param value - Parsed JSON.
 * @returns The strings found at any depth.
 */
function stringsOf(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(stringsOf);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([name, child]) => [name, ...stringsOf(child)]);
  }
  return [];
}

/**
 * Lists the byte strings a string of a frame may stand for.
 *
 * @param text - String found in a frame.
 * @returns Its UTF-8 bytes, and its hexadecimal, base64 and base64url
 *   decodings when it has that form, each as one character per byte. Base64
 *   is decoded at each of its four alignments, so a value that only holds
 *   part of an encoded text still decodes.
 */
function decodings(text: string): string[] {
  const decoded = [Buffer.from(text, 'utf8').toString('latin1')];
  if (/^(?:[0-9a-fA-F]{2})+$/.test(text)) {
    decoded.push(Buffer.from(text, 'hex').toString('latin1'));
  }
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) {
    for (let skip = 0; skip < 4; skip += 1) {
      decoded.push(Buffer.from(text.slice(skip), 'base64').toString('latin1'));
    }
  }
  return decoded;
}

/**
 * Tells whether recorded traffic carries a plaintext, or a piece of it: as
 * it is in the text of a frame, or inside any string of a frame in UTF-8,
 * hexadecimal, base64 or base64url.
 *
 * @param log - Recorded traffic of a tab.
 * @param plaintext - Text that must not have travelled; at least
 *   `PLAINTEXT_FRAGMENT_BYTES` bytes of UTF-8, so that no piece of it can be
 *   found by chance in random bytes.
 * @returns `true` when any frame holds `PLAINTEXT_FRAGMENT_BYTES`
 *   consecutive bytes of the plaintext.
 * @throws {Error} When the plaintext is too short to be searched for safely.
 */
export function carriesPlaintext(log: WireLog, plaintext: string): boolean {
  return log.frames.some((frame) => holdsPlaintext([frame.text, frame.json], plaintext));
}

/**
 * Tells whether a value holds a plaintext, or a piece of it, in any of its
 * strings (property names included), as text or encoded in hexadecimal,
 * base64 or base64url. Unlike a search for a few characters, it cannot match
 * random keys or ciphertexts by chance.
 *
 * @param value - A string, or any parsed JSON value (a frame, a snapshot, a
 *   dump of the browser's storage).
 * @param plaintext - Text that must not be there; at least
 *   `PLAINTEXT_FRAGMENT_BYTES` bytes of UTF-8.
 * @returns `true` when a string of the value holds `PLAINTEXT_FRAGMENT_BYTES`
 *   consecutive bytes of the plaintext.
 * @throws {Error} When the plaintext is too short to be searched for safely.
 */
export function holdsPlaintext(value: unknown, plaintext: string): boolean {
  const bytes = Buffer.from(plaintext, 'utf8');
  if (bytes.length < PLAINTEXT_FRAGMENT_BYTES) {
    throw new Error(
      `A plaintext searched for needs at least ${String(PLAINTEXT_FRAGMENT_BYTES)} bytes: "${plaintext}" is too short.`,
    );
  }
  const fragments = Array.from(
    { length: bytes.length - PLAINTEXT_FRAGMENT_BYTES + 1 },
    (_, start) => bytes.subarray(start, start + PLAINTEXT_FRAGMENT_BYTES).toString('latin1'),
  );
  return stringsOf(value).some((text) =>
    decodings(text).some((decoded) => fragments.some((fragment) => decoded.includes(fragment))),
  );
}

/**
 * Lists the words a value can say, so that a search for a word cannot match
 * random bytes: its property names as they are (they are chosen by the code,
 * never random), and its strings with their long opaque tokens (keys,
 * ciphertexts, identifiers) left out.
 *
 * @param value - A string, or any parsed JSON value.
 * @returns One line per property name or string, joined by line breaks.
 */
export function readableWords(value: unknown): string {
  if (typeof value === 'string') {
    return withoutOpaqueTokens(value);
  }
  if (Array.isArray(value)) {
    return value.map(readableWords).join('\n');
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value)
      .map(([name, child]) => `${name}\n${readableWords(child)}`)
      .join('\n');
  }
  return '';
}

/**
 * Creates a room from the home page, without entering it yet.
 *
 * @param page - Tab to use.
 * @returns The room identifier found in the address.
 */
export async function createRoom(page: Page): Promise<string> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Créer une salle' }).click();
  await expect(page).toHaveURL(ROOM_PATH);
  return roomIdOf(page.url());
}

/**
 * Extracts the room identifier from a room URL.
 *
 * @param url - Address of a room page.
 * @returns The 22-character identifier.
 * @throws {Error} When the URL is not a room address.
 */
export function roomIdOf(url: string): string {
  const match = ROOM_PATH.exec(new URL(url).pathname);
  if (match?.[1] === undefined) {
    throw new Error(`Not a room address: ${url}`);
  }
  return match[1];
}

/**
 * Picks a pseudo on the join form and submits it, without waiting for the
 * outcome.
 *
 * @param page - Tab showing the join form.
 * @param pseudo - Pseudo to take: a card name or a free pseudo.
 */
export async function submitPseudo(page: Page, pseudo: string): Promise<void> {
  const choices = page.locator('.join__choices');
  if ((CARD_PSEUDOS as readonly string[]).includes(pseudo)) {
    await choices.locator('label', { hasText: pseudo }).click();
  } else {
    await choices.locator('label', { hasText: 'Autre pseudo' }).click();
    await page.getByLabel('Votre pseudo').fill(pseudo);
  }
  await page.getByRole('button', { name: /^Entrer/ }).click();
}

/**
 * Takes a pseudo and waits until the tab is connected to the relay.
 *
 * @param page - Tab showing the join form.
 * @param pseudo - Pseudo to take.
 */
export async function enterRoom(page: Page, pseudo: string): Promise<void> {
  await submitPseudo(page, pseudo);
  await expect(page.getByText(CONNECTED_TEXT)).toBeAttached();
  await expect(page.getByText('Qui êtes-vous dans cet onglet')).toHaveCount(0);
}

/**
 * Opens a room link in a tab and takes a pseudo.
 *
 * @param page - Tab to use.
 * @param roomId - Room to open.
 * @param pseudo - Pseudo to take.
 */
export async function joinRoom(page: Page, roomId: string, pseudo: string): Promise<void> {
  await page.goto(`/r/${roomId}`);
  await enterRoom(page, pseudo);
}

/**
 * Chooses the correspondent when the room has more than one: the header then
 * shows a picker instead of a single name. Does nothing without a picker.
 *
 * @param page - Tab showing a conversation.
 * @param peer - Correspondent to talk to.
 */
export async function selectPeer(page: Page, peer: string): Promise<void> {
  const picker = page.getByRole('combobox', { name: 'Correspondant' });
  if ((await picker.count()) > 0) {
    await picker.selectOption({ label: `${peer}, en ligne` });
  }
}

/**
 * Locates the composer's text field.
 *
 * @param page - Tab showing a conversation.
 * @param peer - Correspondent the field is addressed to.
 * @returns The textarea locator.
 */
export function composer(page: Page, peer: string): ReturnType<Page['getByRole']> {
  return page.getByRole('textbox', { name: `Message pour ${peer}` });
}

/**
 * Longest wait, in milliseconds, between closing the tab of a participant and
 * the other tab saying it is offline. No timer of the app stands in between:
 * the relay announces a departure as soon as the runtime reports the closed
 * socket (`webSocketClose` in `worker/room-relay.ts`), and the page shows the
 * presence it receives. What remains is the time the browser takes to close
 * the tab and the local runtime takes to run the handler, which only depends
 * on how busy the machine is: Playwright's default of 5 s was exceeded once
 * on a loaded machine. 15 s is three times that default.
 */
const DEPARTURE_TIMEOUT_MS = 15_000;

/**
 * Closes the tab of a participant and waits until another tab shows them
 * offline, so that what follows runs with the participant away.
 *
 * @param leaving - Tab of the participant who leaves; closed by this call.
 * @param observer - Tab that must show the departure.
 * @param pseudo - Pseudo of the participant who leaves.
 */
export async function closeAndWaitOffline(
  leaving: Page,
  observer: Page,
  pseudo: string,
): Promise<void> {
  await leaving.close();
  await expect(observer.getByText(`${pseudo} hors ligne`)).toBeVisible({
    timeout: DEPARTURE_TIMEOUT_MS,
  });
}

/**
 * Types a message and sends it with the Enter key.
 *
 * @param page - Tab showing a conversation.
 * @param peer - Correspondent.
 * @param text - Message text.
 */
export async function sendMessage(page: Page, peer: string, text: string): Promise<void> {
  const field = composer(page, peer);
  await field.fill(text);
  await field.press('Enter');
}

/**
 * Locates the messages of the conversation.
 *
 * @param page - Tab showing a conversation.
 * @returns A locator of the message elements, oldest first.
 */
export function messages(page: Page): ReturnType<Page['locator']> {
  return page.getByRole('log', { name: 'Messages' }).locator('.message');
}

/**
 * Locates the messages the tab rejected (altered, replayed, unreadable).
 *
 * @param page - Tab showing a conversation.
 * @returns A locator of the rejection notices.
 */
export function rejectedMessages(page: Page): ReturnType<Page['locator']> {
  return page.getByRole('log', { name: 'Messages' }).locator('.message--rejected');
}

/**
 * Reads the texts of the messages that were decrypted or sent, in display order.
 *
 * @param page - Tab showing a conversation.
 * @returns The bubble texts, rejected messages left out.
 */
export async function messageTexts(page: Page): Promise<string[]> {
  return page
    .getByRole('log', { name: 'Messages' })
    .locator('.message:not(.message--rejected) .message__bubble')
    .allInnerTexts();
}

/** Public and private material of one identity, as stored by a tab. */
export interface StoredIdentity {
  /** Ed25519 identity public key, base64url. */
  readonly identityPublic: string;
  /** Every private key of the identity (identity, signed and one-time prekeys), base64url. */
  readonly privateKeys: string[];
  /** Number of one-time prekeys held. */
  readonly oneTimePrekeys: number;
}

/**
 * Reads the identity a tab stored in IndexedDB for a room and pseudo.
 *
 * @param page - Any tab of the browser context that holds the identity.
 * @param roomId - Room identifier.
 * @param pseudo - Pseudo.
 * @returns The identity, or `null` when none is stored.
 */
export async function readStoredIdentity(
  page: Page,
  roomId: string,
  pseudo: string,
): Promise<StoredIdentity | null> {
  const raw = await page.evaluate(
    async ([room, name]) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('huis-clos.keystore');
        request.onsuccess = () => {
          resolve(request.result);
        };
        request.onerror = () => {
          reject(request.error ?? new Error('IndexedDB refused to open'));
        };
      });
      const record = await new Promise<unknown>((resolve) => {
        const request = database
          .transaction('identity')
          .objectStore('identity')
          .get(`${room}/${name}`);
        request.onsuccess = () => {
          resolve(request.result);
        };
      });
      database.close();
      if (record === undefined) {
        return null;
      }
      const stored = record as {
        identityKeyPair: { privateKey: Uint8Array; publicKey: Uint8Array };
        signedPrekey: { keyPair: { privateKey: Uint8Array } };
        oneTimePrekeys: { keyPair: { privateKey: Uint8Array } }[];
      };
      return {
        identityPublic: Array.from(stored.identityKeyPair.publicKey),
        privateKeys: [
          Array.from(stored.identityKeyPair.privateKey),
          Array.from(stored.signedPrekey.keyPair.privateKey),
          ...stored.oneTimePrekeys.map((prekey) => Array.from(prekey.keyPair.privateKey)),
        ],
        oneTimePrekeys: stored.oneTimePrekeys.length,
      };
    },
    [roomId, pseudo] as const,
  );
  if (raw === null) {
    return null;
  }
  return {
    identityPublic: encodeBase64Url(Uint8Array.from(raw.identityPublic)),
    privateKeys: raw.privateKeys.map((bytes) => encodeBase64Url(Uint8Array.from(bytes))),
    oneTimePrekeys: raw.oneTimePrekeys,
  };
}

/**
 * Counts the records of each store of the key store in the tab's browser.
 *
 * @param page - Any tab of the browser context.
 * @returns The record count of the `identity`, `sessions` and `messages` stores.
 */
export async function countStoredRecords(
  page: Page,
): Promise<Record<'identity' | 'sessions' | 'messages', number>> {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('huis-clos.keystore');
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        reject(request.error ?? new Error('IndexedDB refused to open'));
      };
    });
    const count = (store: string): Promise<number> =>
      new Promise((resolve) => {
        const request = database.transaction(store).objectStore(store).count();
        request.onsuccess = () => {
          resolve(request.result);
        };
      });
    const result = {
      identity: await count('identity'),
      sessions: await count('sessions'),
      messages: await count('messages'),
    };
    database.close();
    return result;
  });
}

/** Decoded parts of an envelope payload, all public. */
export interface PayloadParts {
  /** `initial` when the message carries the X3DH header. */
  readonly kind: 'initial' | 'normal';
  /** Ratchet public key of the sender, base64url. */
  readonly ratchetKey: string;
  /** Length of the sender's previous chain. */
  readonly previousChainLength: number;
  /** Position of the message in its chain. */
  readonly messageNumber: number;
  /** Ciphertext followed by its authentication tag, base64url. */
  readonly ciphertext: string;
}

/** Size in bytes of the X3DH initial header of an initial payload. */
const INITIAL_HEADER_BYTES = 73;

/** Size in bytes of a Double Ratchet header: key, previous chain length, message number. */
const RATCHET_HEADER_BYTES = 40;

/** Size in bytes of a ratchet public key. */
const RATCHET_KEY_BYTES = 32;

/**
 * Splits an envelope payload into its public parts, following the documented
 * wire format (`src/features/conversation/payload.ts`).
 *
 * @param payload - Payload as sent in an `envelope.send` frame.
 * @returns The decoded header fields and the ciphertext.
 * @throws {Error} When the payload is not base64url or is too short.
 */
export function parsePayload(payload: string): PayloadParts {
  const bytes = Buffer.from(payload, 'base64url');
  const kind = bytes[1] === 1 ? 'initial' : 'normal';
  const start = 2 + (kind === 'initial' ? INITIAL_HEADER_BYTES : 0);
  const header = bytes.subarray(start, start + RATCHET_HEADER_BYTES);
  if (header.length !== RATCHET_HEADER_BYTES) {
    throw new Error('The payload is shorter than a Double Ratchet header.');
  }
  return {
    kind,
    ratchetKey: header.subarray(0, RATCHET_KEY_BYTES).toString('base64url'),
    previousChainLength: header.readUInt32BE(RATCHET_KEY_BYTES),
    messageNumber: header.readUInt32BE(RATCHET_KEY_BYTES + 4),
    ciphertext: bytes.subarray(start + RATCHET_HEADER_BYTES).toString('base64url'),
  };
}
