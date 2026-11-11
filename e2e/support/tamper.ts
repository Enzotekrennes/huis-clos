/**
 * Alters or repeats the next envelope a tab receives, on demand, from
 * outside: the relay and the page code are untouched.
 *
 * Exposes `tamperDeliveries`. Unlike `interceptDeliveries` (which holds the
 * first deliveries and rewrites them as a batch), the interference is armed
 * at the moment the test chooses and applies to the next delivery only, so
 * earlier and later messages pass untouched.
 */
import { randomUUID } from 'node:crypto';

import type { Page } from '@playwright/test';

/** Pattern of the room WebSocket address. */
const ROOM_SOCKET = /\/ws\//;

/** Arming switches of a tab's deliveries. */
export interface Tamper {
  /** The next `envelope.deliver` frame reaches the page with its last character changed. */
  alterNext(): void;
  /** The next `envelope.deliver` frame reaches the page twice, the copy under a new identifier. */
  repeatNext(): void;
}

/** The fields of a delivery this module reads. */
interface Delivery {
  type?: string;
  payload?: string;
  id?: string;
}

/**
 * Parses relay text as a delivery frame, leniently.
 *
 * @param text - Text received from the relay.
 * @returns The frame when it is an `envelope.deliver` with a string payload, else `null`.
 */
function asDelivery(text: string): Delivery | null {
  try {
    const frame = JSON.parse(text) as Delivery;
    return frame.type === 'envelope.deliver' && typeof frame.payload === 'string' ? frame : null;
  } catch {
    return null;
  }
}

/**
 * Wraps the room socket of a tab so that its next delivery can be altered or repeated.
 *
 * @param page - Tab to interfere with; call before it opens the room.
 * @returns The switches. Nothing is altered until one is armed.
 */
export async function tamperDeliveries(page: Page): Promise<Tamper> {
  let alter = false;
  let repeat = false;
  await page.routeWebSocket(ROOM_SOCKET, (route) => {
    const server = route.connectToServer();
    route.onMessage((message) => {
      server.send(message);
    });
    server.onMessage((message) => {
      const frame = asDelivery(typeof message === 'string' ? message : message.toString('utf8'));
      if (frame?.payload === undefined) {
        route.send(message);
        return;
      }
      if (alter) {
        alter = false;
        const last = frame.payload.slice(-1);
        route.send(
          JSON.stringify({
            ...frame,
            payload: frame.payload.slice(0, -1) + (last === 'A' ? 'B' : 'A'),
          }),
        );
        return;
      }
      route.send(message);
      if (repeat) {
        repeat = false;
        // The same envelope again, under a new identifier: a replay the tab must refuse.
        route.send(JSON.stringify({ ...frame, id: randomUUID() }));
      }
    });
  });
  return {
    alterNext() {
      alter = true;
    },
    repeatNext() {
      repeat = true;
    },
  };
}
