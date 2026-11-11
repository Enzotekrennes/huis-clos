/**
 * Simulated outages of the relay for the end-to-end specs, played from
 * outside: the room WebSocket is refused, closed with the quota code or
 * bridged to the real relay, and the answer of `/api/health` is replaced by
 * one of the shapes a daily quota or an ordinary outage could produce. Every
 * connection attempt and every health check is counted, so a spec can prove
 * that nothing is tried while the client says it waits.
 *
 * Exposes `controlOutage`, `wakeUp` and the `Outage`, `SocketMode` and
 * `HealthMode` types. None of this is the real quota: the local relay cannot
 * reach it. The page code and the relay are untouched.
 */
import type { Page, WebSocketRoute } from '@playwright/test';

/** Pattern of the room WebSocket address. */
const ROOM_SOCKET = /\/ws\//;

/** WebSocket close code the relay uses when a free quota is reached. */
const QUOTA_CLOSE_CODE = 4003;

/** What the room WebSocket does when the page opens it. */
export type SocketMode =
  /** Bridged to the real relay. */
  | 'pass'
  /** Closed at once with a generic code: a handshake that fails. */
  | 'refuse'
  /** Closed at once with the relay's quota code. */
  | 'quota-code';

/** What `/api/health` answers. */
export type HealthMode =
  /** The real relay answers. */
  | 'real'
  /** The request fails at the network level, as with no connection. */
  | 'unreachable'
  /** 503 with the body `{"status":"quota-exceeded"}`. */
  | 'quota'
  /** 503 with the body `{"status":"unavailable"}`. */
  | 'unavailable'
  /** 429 with an HTML page whose heading is "Error 1027", as the hosting platform's page is assumed to be. */
  | 'cloudflare-1027-html'
  /** 503 with the plain text `error code: 1027`. */
  | 'cloudflare-1027-text'
  /** 503 with a page that only mentions the number 1027, not as an error code: must not read as a quota. */
  | 'decoy-1027';

/** Counters of what the page tried. */
export interface OutageCounts {
  /** WebSocket opened by the page, whatever became of it. */
  sockets: number;
  /** Health checks sent by the page. */
  health: number;
}

/** Control of the relay link of one tab. */
export interface Outage {
  /** What the page tried since the control was installed. */
  readonly counts: OutageCounts;
  /** Changes what the next WebSocket does. */
  setSockets(mode: SocketMode): void;
  /** Changes what the next health check receives. */
  setHealth(mode: HealthMode): void;
  /** Closes the connections that are open, with a generic code. */
  cut(): void;
}

/**
 * Builds the health answer of a simulated mode.
 *
 * @param mode - Mode other than `real` and `unreachable`.
 * @returns Status, content type and body.
 */
function simulatedHealth(mode: Exclude<HealthMode, 'real' | 'unreachable'>): {
  status: number;
  contentType: string;
  body: string;
} {
  switch (mode) {
    case 'quota':
      return { status: 503, contentType: 'application/json', body: '{"status":"quota-exceeded"}' };
    case 'unavailable':
      return { status: 503, contentType: 'application/json', body: '{"status":"unavailable"}' };
    case 'cloudflare-1027-html':
      return {
        status: 429,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><title>Worker exceeded resource limits | Cloudflare</title><h1>Error <span>1027</span></h1><p>You have exceeded the daily request limit.</p>',
      };
    case 'cloudflare-1027-text':
      return { status: 503, contentType: 'text/plain', body: 'error code: 1027' };
    case 'decoy-1027':
      return {
        status: 503,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><title>Service unavailable</title><h1>Service unavailable</h1><p>Reference 1027 of the maintenance window.</p>',
      };
  }
}

/**
 * Puts the relay link of a tab under the test's control.
 *
 * @param page - Tab to control; call before it opens the room.
 * @returns The control. Initially the sockets pass and the health check is real.
 */
export async function controlOutage(page: Page): Promise<Outage> {
  let socketMode: SocketMode = 'pass';
  let healthMode: HealthMode = 'real';
  const counts: OutageCounts = { sockets: 0, health: 0 };
  const open = new Set<{ readonly route: WebSocketRoute; readonly server: WebSocketRoute }>();

  await page.routeWebSocket(ROOM_SOCKET, (route) => {
    counts.sockets += 1;
    if (socketMode === 'refuse') {
      void route.close({ code: 1011, reason: 'relay refused by the test' });
      return;
    }
    if (socketMode === 'quota-code') {
      void route.close({ code: QUOTA_CLOSE_CODE, reason: 'quota simulated by the test' });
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

  await page.route('**/api/health', async (route) => {
    counts.health += 1;
    if (healthMode === 'real') {
      await route.continue();
      return;
    }
    if (healthMode === 'unreachable') {
      await route.abort('connectionrefused');
      return;
    }
    const answer = simulatedHealth(healthMode);
    await route.fulfill({
      status: answer.status,
      contentType: answer.contentType,
      body: answer.body,
    });
  });

  return {
    counts,
    setSockets(mode) {
      socketMode = mode;
    },
    setHealth(mode) {
      healthMode = mode;
    },
    cut() {
      for (const { route, server } of [...open]) {
        void server.close();
        void route.close({ code: 1011, reason: 'relay link cut by the test' });
      }
      open.clear();
    },
  };
}

/**
 * Plays the two signals a tab gets when its visitor comes back: the tab
 * returns to the foreground, then the device gets its network back.
 *
 * @param page - Tab to wake.
 * @param signal - `visible` dispatches a `visibilitychange` with the document
 *   made visible again, after a hidden period; `online` dispatches the
 *   `online` event of the window.
 * @remarks Headless Chromium keeps every page visible, so the visibility
 *   change is simulated by overriding `document.visibilityState` and firing
 *   the event the application listens to.
 */
export async function wakeUp(page: Page, signal: 'visible' | 'online'): Promise<void> {
  await page.evaluate((kind) => {
    if (kind === 'online') {
      window.dispatchEvent(new Event('online'));
      return;
    }
    const setVisibility = (value: 'hidden' | 'visible'): void => {
      Object.defineProperty(document, 'visibilityState', { value, configurable: true });
      Object.defineProperty(document, 'hidden', { value: value === 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    setVisibility('hidden');
    setVisibility('visible');
  }, signal);
}
