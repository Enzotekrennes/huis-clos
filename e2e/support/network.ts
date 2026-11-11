/**
 * Network interference for the end-to-end specs: reorders, alters or repeats
 * the envelopes the relay delivers to a tab, and cuts the tab's connection to
 * the relay. All of it happens between the page and the relay, from outside
 * the application.
 *
 * Exposes `interceptDeliveries` and `controlRelayLink`. Both wrap the page's
 * room WebSocket with Playwright's WebSocket routing; the relay and the page
 * code are untouched.
 */
import type { Page, WebSocketRoute } from '@playwright/test';

/** Pattern of the room WebSocket address. */
const ROOM_SOCKET = /\/ws\//;

/** An `envelope.deliver` frame as the relay sends it. */
export interface DeliverFrame {
  readonly type: 'envelope.deliver';
  readonly id: string;
  readonly sender: string;
  readonly payload: string;
  readonly receivedAt: number;
}

/**
 * Tells whether a relay frame is an envelope delivery.
 *
 * @param value - Parsed frame.
 * @returns `true` for an `envelope.deliver` frame.
 */
function isDeliver(value: unknown): value is DeliverFrame {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { type?: unknown }).type === 'envelope.deliver'
  );
}

/**
 * Parses relay text into a frame when it is JSON.
 *
 * @param text - Text received from the relay.
 * @returns The parsed value, or `undefined` when it is not JSON.
 */
function parseFrame(text: string | Buffer): unknown {
  try {
    return JSON.parse(typeof text === 'string' ? text : text.toString('utf8'));
  } catch {
    return undefined;
  }
}

/**
 * Holds back the first deliveries a page receives, then hands
 * the page a different sequence: reordered, altered or repeated.
 *
 * @param page - Tab to interfere with; call before it opens the room.
 * @param count - Number of `envelope.deliver` frames to collect, across the
 *   page's connections; once released, later deliveries pass through.
 * @param release - Receives the collected frames in the order the relay sent
 *   them and returns the frames the page will receive, in that order. Later
 *   deliveries pass through untouched.
 */
export async function interceptDeliveries(
  page: Page,
  count: number,
  release: (held: readonly DeliverFrame[]) => DeliverFrame[],
): Promise<void> {
  const held: DeliverFrame[] = [];
  let released = false;
  await page.routeWebSocket(ROOM_SOCKET, (route) => {
    const server = route.connectToServer();
    route.onMessage((message) => {
      server.send(message);
    });
    server.onMessage((message) => {
      const frame = parseFrame(message);
      if (released || !isDeliver(frame)) {
        route.send(message);
        return;
      }
      held.push(frame);
      if (held.length === count) {
        released = true;
        for (const next of release(held)) {
          route.send(JSON.stringify(next));
        }
      }
    });
  });
}

/** Switch that cuts and restores a tab's link to the relay. */
export interface RelayLink {
  /** Closes the open connection and refuses new ones until `restore` is called. */
  cut(): void;
  /** Lets the tab reach the relay again. */
  restore(): void;
}

/**
 * Puts the page's relay connection under the test's control.
 *
 * @param page - Tab to control; call before it opens the room.
 * @returns A switch that simulates losing and regaining the network.
 */
export async function controlRelayLink(page: Page): Promise<RelayLink> {
  let cutOff = false;
  const open = new Set<{ readonly route: WebSocketRoute; readonly server: WebSocketRoute }>();
  await page.routeWebSocket(ROOM_SOCKET, (route) => {
    if (cutOff) {
      void route.close({ code: 1011, reason: 'relay link cut by the test' });
      return;
    }
    const server = route.connectToServer();
    const link = { route, server };
    open.add(link);
    route.onMessage((message) => {
      server.send(message);
    });
    server.onMessage((message) => {
      route.send(message);
    });
    route.onClose(() => {
      open.delete(link);
      void server.close();
    });
  });
  return {
    cut() {
      cutOff = true;
      for (const { route, server } of [...open]) {
        void server.close();
        void route.close({ code: 1011, reason: 'relay link cut by the test' });
      }
      open.clear();
    },
    restore() {
      cutOff = false;
    },
  };
}
