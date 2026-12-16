---
title: Getting started
description: Install the project, run it locally with its relay, run the tests, and set the one environment variable it reads.
---

Everything runs on your machine: the page and the relay are served together by the development server. No Cloudflare account is needed until you [deploy](/en/deployment/).

## Prerequisites

- **Node.js** `^22.13.0 || >=24` (the `engines` field of `package.json`), with npm.
- For the end-to-end tests only: the **Chromium** build of Playwright, installed once with `npx playwright install chromium`.

## Install

From the root of the repository:

```bash
npm ci
```

## Run it locally

```bash
npm run dev
```

Vite prints the local address (port 5173 unless it is taken). The Cloudflare plugin runs the Worker and its Durable Object in the local Workers runtime, on the same origin as the page, so the relay you talk to is the real one.

Then:

1. Open the address and choose **Create a room**.
2. Pick a pseudo, for example Alice.
3. Copy the room link, open it in a second tab and pick another pseudo, for example Bob.

Two tabs of the same browser are two different people: each tab keeps its own identity.

## Run the tests

| Command                | What it checks                                                                                                                                            |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run lint`         | ESLint with type-aware rules, TSDoc on every function, and the rule that a feature is imported through its `index.ts`.                                    |
| `npm run typecheck`    | TypeScript, on the page, the Worker, the configuration files and the scripts.                                                                             |
| `npm test`             | Unit and integration tests with Vitest, in two projects: `app` (the code of `src/`, in jsdom) and `worker` (the relay, inside the local Workers runtime). |
| `npm run test:e2e`     | Two-tab journeys with Playwright, in Chromium.                                                                                                            |
| `npm run format:check` | Prettier formatting.                                                                                                                                      |

`npm run test:e2e` builds the production bundle and serves it with `vite preview` on port 4173. Set `E2E_PORT` to use another port.

The protocol has its own published test vectors in `test-vectors/`, replayed by the unit tests:

```bash
npx vitest run src/protocol/x3dh/x3dh.vectors.test.ts src/protocol/double-ratchet/double-ratchet.vectors.test.ts
```

## Environment variables

The app reads one setting, at build time. Vite reads it from `.env` (never committed) or from the environment; `.env.example` documents it.

| Variable           | Required                              | Meaning                                                                                                                                      |
| ------------------ | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_CONTACT_URL` | No in local use; yes for a deployment | Where a visitor can reach whoever runs the demo: an `https:` or `mailto:` address, shown as the contact line of the "Data and privacy" page. |

- Left unset or empty, the page is shown without a contact line.
- Any other value than an `https:` or `mailto:` address stops the build.
- `npm run check:deploy` fails while the value is missing or invalid.
- Like every `VITE_*` value, it ends up in the public bundle: never put a secret in it. The app needs no secret at all.

## Other scripts

| Command                 | Effect                                                                         |
| ----------------------- | ------------------------------------------------------------------------------ |
| `npm run build`         | Type-checks, then builds the page and the Worker into `dist/`.                 |
| `npm run preview`       | Serves the built bundle, with the built Worker in the local Workers runtime.   |
| `npm run format`        | Rewrites the files with Prettier.                                              |
| `npm run types:worker`  | Regenerates `worker-configuration.d.ts` from `wrangler.jsonc`.                 |
| `npm run assets:readme` | Records the animated demo (`docs/assets/demo.gif`) again from the running app. |

## Build this documentation

The documentation site lives in `documentation/`, with its own `package.json` and lockfile. It needs Node.js `>=22.23.4`, and the dependencies of the root project must be installed, because the API reference is generated from the application code.

```bash
cd documentation
npm ci
npm run dev        # local site
npm run build      # static site in documentation/dist/, with link validation
npm run docs:api   # regenerate the API reference only
```

The pages under `reference/` are generated: fix the TSDoc comment in the code, never the page.
