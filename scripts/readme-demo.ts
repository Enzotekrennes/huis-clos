/**
 * Records the animated demo of the README, `docs/assets/demo.gif`: Alice's
 * and Bob's tabs side by side, each with its server view docked under the
 * conversation. Alice writes, the relay holds only ciphertext, Bob reads the
 * plaintext and answers.
 *
 * Run with `npm run assets:readme`. The script joins the app when it is
 * already served on its port (or on the origin given with `--url`), starts
 * the development server itself otherwise, plays the journey in two isolated
 * Chromium contexts, and overwrites the GIF. Nothing in it is mocked: the
 * tabs run the real app against the real local relay.
 *
 * One thing is staged for the camera: the delivery of Alice's message to Bob
 * is held back between the relay and Bob's tab until the frame "in transit"
 * is taken. Without it the envelope leaves the relay within milliseconds and
 * its ciphertext could never be shown. The relay and the page code are
 * untouched; the hold is a slow network link, nothing more.
 *
 * Every wait is a condition on what the pages show. The durations below are
 * reading pauses written into the GIF frames, not delays of the script.
 */
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { chromium, expect, type Browser, type Page } from '@playwright/test';
import sharp from 'sharp';
import { createServer } from 'vite';

import { composer, createRoom, enterRoom, joinRoom, messageTexts } from '../e2e/support/room.ts';
import { serverPanel } from '../e2e/support/server-view.ts';
import { envelopeDeliverFrameSchema } from '../src/shared/frames.ts';
import { HEALTH_PATH, relayHealthSchema } from '../src/shared/health.ts';

/** Root of the repository: the script lives in `scripts/`. */
const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '..');

/** File the recording is written to. */
const OUTPUT_PATH = path.join(REPOSITORY_ROOT, 'docs', 'assets', 'demo.gif');

/**
 * Port of the development server this script starts. Its own, so it never
 * joins by accident the usual development server (5173) or the preview
 * server of the end-to-end specs (4173).
 */
const DEMO_PORT = 4361;

/** Time granted to one health request, in milliseconds. */
const HEALTH_TIMEOUT_MS = 2_000;

/** Time granted to the development server to answer its health check, in milliseconds. */
const APP_START_TIMEOUT_MS = 60_000;

/** Width of the GIF, in pixels: about the width of a README on a desktop screen. */
const GIF_WIDTH = 1200;

/**
 * Size of each tab, in CSS pixels. 640 is the narrowest width at which the
 * app docks the server view under the conversation instead of hiding it
 * behind a tab; the height leaves room for two messages above the dock, which
 * takes 40 % of it.
 */
const TAB_VIEWPORT = { width: 640, height: 800 } as const;

/**
 * Device scale factor of the tabs, so that two of them fill the GIF width
 * exactly: Chromium renders the text at its final size, which stays sharper
 * than a resized screenshot.
 */
const TAB_SCALE = GIF_WIDTH / 2 / TAB_VIEWPORT.width;

/** Height of the band that names the two tabs above them, in pixels. */
const LABEL_BAND_HEIGHT = 34;

/** Height of the caption band under the tabs, in pixels. */
const CAPTION_BAND_HEIGHT = 46;

/** Pattern of the room WebSocket address. */
const ROOM_SOCKET = /\/ws\//;

/** No-break space, required by French typography before `:` and `?`. */
const NBSP = ' ';

/** Message Alice writes. */
const MESSAGE = `On se retrouve à 18${NBSP}h au café${NBSP}?`;

/** Answer Bob writes. */
const REPLY = 'Parfait, j’y serai.';

/** Captions shown under the tabs, one per moment of the journey. */
const CAPTIONS = {
  room: 'Alice et Bob sont dans la même salle. En bas, ce que le relais stocke et relaie.',
  writing: 'Alice écrit un message en clair.',
  inTransit: `En transit${NBSP}: le relais ne détient que du chiffré.`,
  delivered: 'Bob le lit en clair. Le relais a supprimé l’enveloppe.',
  answering: 'Bob répond.',
  answered: 'Alice lit la réponse. Le relais n’a vu que des clés publiques et du chiffré.',
} as const;

/** Characters typed between two frames while a message is being written. */
const TYPING_CHUNK_CHARACTERS = 2;

/** Display time of one frame of typing, in milliseconds. */
const TYPING_FRAME_MS = 80;

/** Reading pause on the opening frame, in milliseconds. */
const ROOM_PAUSE_MS = 2_200;

/** Reading pause on the envelope in transit, the frame the demo exists for, in milliseconds. */
const IN_TRANSIT_PAUSE_MS = 4_000;

/** Reading pause once Bob has read the message, in milliseconds. */
const DELIVERED_PAUSE_MS = 2_800;

/** Reading pause on the last frame, before the GIF starts over, in milliseconds. */
const ANSWERED_PAUSE_MS = 3_500;

/** Weight the GIF should stay under to load quickly in a README, in bytes. */
const GIF_WEIGHT_BUDGET_BYTES = 3_000_000;

/** One image of the GIF. */
interface Frame {
  /** The picture, PNG-encoded. */
  readonly png: Buffer;
  /** Time the picture stays on screen, in milliseconds. */
  readonly delayMs: number;
}

/** The pages of a recording and the frames taken so far. */
interface Recording {
  /** Alice's tab. */
  readonly alice: Page;
  /** Bob's tab. */
  readonly bob: Page;
  /** Page that frames the two tabs side by side, with labels and a caption. */
  readonly stage: Page;
  /** Frames in display order. */
  readonly frames: Frame[];
}

/** A running app the journey can be played against. */
interface App {
  /** Origin the app is served on, without a trailing slash. */
  readonly origin: string;
  /** Stops the server this script started; does nothing for a joined app. */
  readonly stop: () => Promise<void>;
}

/**
 * Tells whether the app answers its health check on an origin.
 *
 * @param origin - Origin to probe, for example `http://localhost:4361`.
 * @returns `true` when the relay's health route answers `ok` there; `false`
 *   when nothing listens, when another program answers, or when the relay is
 *   not ready.
 */
async function isAppServed(origin: string): Promise<boolean> {
  try {
    const response = await fetch(new URL(HEALTH_PATH, origin), {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    const health = relayHealthSchema.safeParse(await response.json());
    return response.ok && health.success && health.data.status === 'ok';
  } catch {
    // A refused connection, a timeout or a body that is not JSON all mean the
    // same thing here: the app is not served on this origin.
    return false;
  }
}

/**
 * Joins the app when it is already served, starts the development server
 * otherwise.
 *
 * @param requestedOrigin - Origin given with `--url`, or `undefined` to use
 *   this script's own port.
 * @returns The origin to play against and the way to stop what was started.
 * @throws {Error} When `--url` names an origin where the app does not answer,
 *   or when the development server does not become healthy in time.
 * @remarks May start a Vite development server (with the local Workers
 *   runtime) on `DEMO_PORT`.
 */
async function ensureApp(requestedOrigin: string | undefined): Promise<App> {
  const origin = (requestedOrigin ?? `http://localhost:${String(DEMO_PORT)}`).replace(/\/+$/, '');
  if (await isAppServed(origin)) {
    console.log(`Joining the app already served on ${origin}.`);
    return { origin, stop: () => Promise.resolve() };
  }
  if (requestedOrigin !== undefined) {
    throw new Error(
      `The app does not answer on ${origin}${HEALTH_PATH}. Start it there (npm run dev -- --port <port>), or run without --url to let this script start it.`,
    );
  }
  console.log(`Starting the development server on ${origin}.`);
  const server = await createServer({
    root: REPOSITORY_ROOT,
    logLevel: 'warn',
    server: { port: DEMO_PORT, strictPort: true },
  });
  try {
    await server.listen();
    await expect
      .poll(() => isAppServed(origin), {
        message: `The development server did not answer ${HEALTH_PATH} in time.`,
        timeout: APP_START_TIMEOUT_MS,
      })
      .toBe(true);
  } catch (error) {
    await server.close();
    throw error;
  }
  return { origin, stop: () => server.close() };
}

/** Gate on the envelopes the relay delivers to a tab. */
interface DeliveryGate {
  /** Hands the tab the deliveries held so far and lets the next ones through. */
  open(): void;
}

/**
 * Tells whether a frame of the relay is an envelope delivery.
 *
 * @param message - Frame as received from the relay.
 * @returns `true` for an `envelope.deliver` frame.
 */
function isDelivery(message: string | Buffer): boolean {
  try {
    const frame: unknown = JSON.parse(typeof message === 'string' ? message : message.toString());
    return envelopeDeliverFrameSchema.safeParse(frame).success;
  } catch {
    // Not JSON, hence not a delivery: the frame is passed on as it is.
    return false;
  }
}

/**
 * Holds back the envelopes the relay delivers to a tab, as a slow link would,
 * until the gate is opened. Every other frame passes at once, in both
 * directions.
 *
 * @param page - Tab to slow down; call before it opens the room.
 * @returns The gate to open.
 */
async function holdDeliveries(page: Page): Promise<DeliveryGate> {
  const held: (() => void)[] = [];
  let isOpen = false;
  await page.routeWebSocket(ROOM_SOCKET, (route) => {
    const relay = route.connectToServer();
    route.onMessage((message) => {
      relay.send(message);
    });
    relay.onMessage((message) => {
      const forward = (): void => {
        route.send(message);
      };
      if (isOpen || !isDelivery(message)) {
        forward();
      } else {
        held.push(forward);
      }
    });
  });
  return {
    open() {
      isOpen = true;
      for (const forward of held.splice(0)) {
        forward();
      }
    },
  };
}

/**
 * Builds the page that frames the two tabs: a label above each, a rule
 * between them and a caption under them, in the colours of `docs/design.md`.
 *
 * @returns The HTML document, without the pictures and the caption text.
 */
function stageDocument(): string {
  const tabWidth = String(GIF_WIDTH / 2);
  const tabHeight = String(TAB_VIEWPORT.height * TAB_SCALE);
  return `<!doctype html>
<html lang="fr">
  <head>
    <meta charset="utf-8" />
    <style>
      html, body { margin: 0; background: #121110; color: #ede8df; }
      body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
      .tabs { position: relative; display: grid; grid-template-columns: ${tabWidth}px ${tabWidth}px; }
      .tabs::after { content: ""; position: absolute; inset: 0 auto 0 ${String(GIF_WIDTH / 2 - 1)}px; width: 2px; background: #847c70; }
      .label { display: flex; align-items: center; box-sizing: border-box; height: ${String(LABEL_BAND_HEIGHT)}px; padding: 0 16px; border-bottom: 1px solid #34312c; color: #aaa398; font-size: 13px; font-weight: 500; letter-spacing: 0.08em; text-transform: uppercase; }
      img { display: block; width: ${tabWidth}px; height: ${tabHeight}px; }
      .caption { display: flex; align-items: center; justify-content: center; box-sizing: border-box; height: ${String(CAPTION_BAND_HEIGHT)}px; margin: 0; border-top: 2px solid #847c70; font-size: 18px; }
    </style>
  </head>
  <body>
    <div class="tabs">
      <span class="label">Onglet d’Alice</span>
      <span class="label">Onglet de Bob</span>
      <img id="left" alt="" />
      <img id="right" alt="" />
    </div>
    <p class="caption" id="caption"></p>
  </body>
</html>`;
}

/**
 * Takes one frame: both tabs as they are now, framed side by side.
 *
 * @param recording - Pages of the recording; receives the frame.
 * @param caption - Sentence shown under the tabs.
 * @param delayMs - Time the frame stays on screen, in milliseconds.
 */
async function captureFrame(recording: Recording, caption: string, delayMs: number): Promise<void> {
  const shoot = (page: Page): Promise<Buffer> =>
    page.screenshot({ type: 'png', animations: 'disabled' });
  const [left, right] = await Promise.all([shoot(recording.alice), shoot(recording.bob)]);
  await recording.stage.evaluate(
    async (shown) => {
      const show = async (id: string, png: string): Promise<void> => {
        const image = document.getElementById(id);
        if (!(image instanceof HTMLImageElement)) {
          throw new Error(`The stage has no picture named ${id}.`);
        }
        image.src = `data:image/png;base64,${png}`;
        await image.decode();
      };
      await Promise.all([show('left', shown.left), show('right', shown.right)]);
      const line = document.getElementById('caption');
      if (line !== null) {
        line.textContent = shown.caption;
      }
    },
    { left: left.toString('base64'), right: right.toString('base64'), caption },
  );
  recording.frames.push({ png: await recording.stage.screenshot({ type: 'png' }), delayMs });
}

/**
 * Writes a message in a tab's composer, a few characters per frame, without
 * sending it.
 *
 * @param recording - Pages of the recording; receives the frames.
 * @param page - Tab that writes.
 * @param peer - Correspondent the composer is addressed to.
 * @param text - Message to write.
 * @param caption - Sentence shown under the tabs meanwhile.
 */
async function writeOnCamera(
  recording: Recording,
  page: Page,
  peer: string,
  text: string,
  caption: string,
): Promise<void> {
  const field = composer(page, peer);
  const chunks = text.match(new RegExp(`.{1,${String(TYPING_CHUNK_CHARACTERS)}}`, 'gu')) ?? [];
  for (const chunk of chunks) {
    await field.pressSequentially(chunk);
    await captureFrame(recording, caption, TYPING_FRAME_MS);
  }
}

/**
 * Waits until a tab's server view has nothing pending and its journal tells
 * that a recipient acknowledged an envelope, which the relay then deleted.
 *
 * @param page - Tab whose panel is read.
 * @param recipient - Pseudo that acknowledged.
 */
async function expectAcknowledged(page: Page, recipient: string): Promise<void> {
  const panel = serverPanel(page);
  await expect(panel.locator('ol.relay__log')).toContainText(`accusé ${recipient}`);
  await expect(panel.locator('.relay__row--pending')).toHaveCount(0);
}

/**
 * Opens the room in both tabs and waits until each sees the other and shows
 * both participants in its server view, with the app's fonts loaded.
 *
 * @param recording - Pages of the recording.
 */
async function enterTheRoom(recording: Recording): Promise<void> {
  const { alice, bob } = recording;
  const roomId = await createRoom(alice);
  await enterRoom(alice, 'Alice');
  await joinRoom(bob, roomId, 'Bob');
  // Attached, not visible: at this width the header may clip the presence text.
  await expect(alice.getByText('Bob en ligne')).toBeAttached();
  await expect(bob.getByText('Alice en ligne')).toBeAttached();
  for (const page of [alice, bob]) {
    await expect(serverPanel(page).locator('.relay__row')).toHaveCount(2);
    await page.evaluate(() => document.fonts.ready);
  }
}

/**
 * Plays the journey and takes its frames: the room, Alice writing, the
 * envelope in transit, Bob reading, Bob answering, Alice reading.
 *
 * @param recording - Pages of the recording; receives the frames.
 * @param bobLink - Gate on the deliveries to Bob's tab, still closed.
 */
async function playJourney(recording: Recording, bobLink: DeliveryGate): Promise<void> {
  const { alice, bob } = recording;
  await enterTheRoom(recording);
  await captureFrame(recording, CAPTIONS.room, ROOM_PAUSE_MS);

  await writeOnCamera(recording, alice, 'Bob', MESSAGE, CAPTIONS.writing);
  await composer(alice, 'Bob').press('Enter');
  await expect(alice.getByText('Envoyé', { exact: true })).toHaveCount(1);
  for (const page of [alice, bob]) {
    await expect(serverPanel(page).locator('.relay__row--pending')).toHaveCount(1);
  }
  await captureFrame(recording, CAPTIONS.inTransit, IN_TRANSIT_PAUSE_MS);

  bobLink.open();
  await expect.poll(() => messageTexts(bob)).toEqual([MESSAGE]);
  await expectAcknowledged(alice, 'Bob');
  await expectAcknowledged(bob, 'Bob');
  await captureFrame(recording, CAPTIONS.delivered, DELIVERED_PAUSE_MS);

  await writeOnCamera(recording, bob, 'Alice', REPLY, CAPTIONS.answering);
  await composer(bob, 'Alice').press('Enter');
  await expect.poll(() => messageTexts(alice)).toEqual([MESSAGE, REPLY]);
  await expect(bob.getByText('Envoyé', { exact: true })).toHaveCount(1);
  await expectAcknowledged(alice, 'Alice');
  await expectAcknowledged(bob, 'Alice');
  await captureFrame(recording, CAPTIONS.answered, ANSWERED_PAUSE_MS);
}

/**
 * Opens a tab of the app in its own browser context, the equivalent of a
 * separate browser profile, in French and without animations.
 *
 * @param browser - Browser to open the context in.
 * @param origin - Origin the app is served on.
 * @returns A blank page of the new context.
 */
async function openTab(browser: Browser, origin: string): Promise<Page> {
  const context = await browser.newContext({
    baseURL: origin,
    locale: 'fr-FR',
    timezoneId: 'Europe/Paris',
    viewport: TAB_VIEWPORT,
    deviceScaleFactor: TAB_SCALE,
    // Transitions end at once: a frame never catches a row half faded in.
    reducedMotion: 'reduce',
  });
  return context.newPage();
}

/**
 * Records the whole demo in a headless Chromium.
 *
 * @param origin - Origin the app is served on.
 * @returns The frames of the GIF, in display order.
 * @throws {Error} When a page does not reach an expected state in time; the
 *   error names the condition that was awaited.
 */
async function recordDemo(origin: string): Promise<Frame[]> {
  const browser = await chromium.launch();
  try {
    const alice = await openTab(browser, origin);
    const bob = await openTab(browser, origin);
    const bobLink = await holdDeliveries(bob);
    const stage = await browser.newPage({
      viewport: {
        width: GIF_WIDTH,
        height: LABEL_BAND_HEIGHT + TAB_VIEWPORT.height * TAB_SCALE + CAPTION_BAND_HEIGHT,
      },
    });
    await stage.setContent(stageDocument());
    const recording: Recording = { alice, bob, stage, frames: [] };
    await playJourney(recording, bobLink);
    return recording.frames;
  } finally {
    await browser.close();
  }
}

/**
 * Assembles the frames into an animated GIF that loops forever.
 *
 * @param frames - Frames in display order, all of the same size.
 * @param outputPath - File to write; replaced when it exists.
 * @remarks Creates the parent folder when needed and writes the file.
 */
async function writeGif(frames: readonly Frame[], outputPath: string): Promise<void> {
  await mkdir(path.dirname(outputPath), { recursive: true });
  await sharp(
    frames.map((frame) => frame.png),
    { join: { animated: true } },
  )
    .gif({
      delay: frames.map((frame) => frame.delayMs),
      loop: 0,
      // Flat interface colours: no dithering keeps the text clean and the file small.
      dither: 0,
      effort: 10,
    })
    .toFile(outputPath);
}

/**
 * Prints what was written, and a warning when the file is heavier than a
 * README should carry.
 *
 * @param frames - Frames of the GIF.
 * @param outputPath - File that was written.
 */
async function report(frames: readonly Frame[], outputPath: string): Promise<void> {
  const { size } = await stat(outputPath);
  const { width, pageHeight } = await sharp(outputPath, { animated: true }).metadata();
  const seconds = frames.reduce((total, frame) => total + frame.delayMs, 0) / 1000;
  console.log(
    `Wrote ${path.relative(REPOSITORY_ROOT, outputPath)}: ${String(width)} x ${String(pageHeight)} px, ${String(frames.length)} frames, ${seconds.toFixed(1)} s, ${(size / 1_000_000).toFixed(2)} MB.`,
  );
  if (size > GIF_WEIGHT_BUDGET_BYTES) {
    console.warn(
      `The GIF is heavier than ${String(GIF_WEIGHT_BUDGET_BYTES / 1_000_000)} MB: shorten the journey or the tab height.`,
    );
  }
}

/**
 * Entry point: joins or starts the app, records the demo, writes the GIF.
 *
 * @remarks Reads `--url <origin>` from the command line. Stops the server it
 *   started, also when the recording fails.
 */
async function main(): Promise<void> {
  const { values } = parseArgs({ options: { url: { type: 'string' } } });
  const app = await ensureApp(values.url);
  try {
    const frames = await recordDemo(app.origin);
    await writeGif(frames, OUTPUT_PATH);
    await report(frames, OUTPUT_PATH);
  } finally {
    await app.stop();
  }
}

await main();
