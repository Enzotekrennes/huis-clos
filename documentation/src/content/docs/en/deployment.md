---
title: Deployment
description: What is needed to put the app online on Cloudflare Workers, the three commands to run, what each setting of wrangler.jsonc does, and what to check afterwards.
---

The page and the relay are deployed together as **one Cloudflare Worker**: static files for the page, and the `RoomRelay` Durable Object for the relay. There is nothing else to host: no database server, no secret, no scheduled job.

:::caution
A public deployment hands a tool that is "educational, not audited" to strangers. The disclaimer is part of the interface; keep it. Read [Threat model and known limitations](/en/threat-model/) first.
:::

## What you need

- A **Cloudflare account**. The free plan is enough: Durable Objects are available on it with SQLite storage, which is the storage the relay uses.
- **Wrangler**, Cloudflare's command-line tool. It is a development dependency of the project, so `npx wrangler` works after `npm ci`. It must be signed in to the account (`npx wrangler login`).
- A **contact address** for `VITE_CONTACT_URL`: an `https:` or `mailto:` address where visitors can reach whoever runs the deployment. It is shown on the "Data and privacy" page and ends up in the public bundle.

## The three commands

From the root of the repository, with `VITE_CONTACT_URL` set in the environment or in a `.env` file of the production mode:

```bash
npm run check:deploy
npm run build
npx wrangler deploy
```

| Command                | What it does                                                                                                                                                          |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check:deploy` | Reads `VITE_CONTACT_URL` as the production build will, and stops with exit code 1 when it is missing or invalid. Deploys nothing and changes no file.                 |
| `npm run build`        | Type-checks, then builds the page and the Worker. The build also refuses an invalid `VITE_CONTACT_URL`, but accepts a missing one: this is why the check comes first. |
| `npx wrangler deploy`  | Uploads the built Worker and its static files to the account.                                                                                                         |

The documentation site is a separate static site (`documentation/dist/`). These commands do not deploy it.

## What `wrangler.jsonc` sets, and why

| Setting                                 | Value                                     | Why                                                                                                                                  |
| --------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `name`                                  | The name of the Worker                    | The public address derives from it, on `<name>.<subdomain>.workers.dev`. Changing it after going online changes the address.         |
| `main`                                  | `./worker/index.ts`                       | Entry point of the Worker: routes and the Durable Object class.                                                                      |
| `compatibility_date`                    | A fixed date                              | Pins the behaviour of the Workers runtime. It must not be later than the release date of the local runtime the project is pinned to. |
| `upload_source_maps`                    | `true`                                    | Uploads the source maps of the Worker with it, so an error reported by the platform can be mapped to the source.                     |
| `workers_dev`                           | `true`                                    | The demo has no domain of its own. Stated explicitly, because the default only holds while no route is declared.                     |
| `preview_urls`                          | `false`                                   | No public address per uploaded version: only the deployed version is reachable.                                                      |
| `observability.logs.enabled`            | `true`                                    | Keeps the lines the Worker writes itself: event names, error codes, error class names, counts.                                       |
| `observability.logs.head_sampling_rate` | `1`                                       | Every invocation: a quota or relay failure is rare and must not be sampled away.                                                     |
| `observability.logs.invocation_logs`    | `false`                                   | No automatic log per request: it would record `/ws/<roomId>`, and the address of a room is what gives access to it.                  |
| `observability.traces.enabled`          | `false`                                   | Trace spans describe each request as well.                                                                                           |
| `assets.not_found_handling`             | `single-page-application`                 | Unknown paths get `index.html`, so client-side addresses survive a reload.                                                           |
| `assets.run_worker_first`               | `/api/*`, `/ws/*`                         | Only these paths run the Worker. Everything else is served as a static file without invoking it.                                     |
| `durable_objects.bindings`              | `ROOM_RELAY` → `RoomRelay`                | The binding the Worker uses to reach the relay of a room.                                                                            |
| `migrations`                            | `v1`, `new_sqlite_classes: ["RoomRelay"]` | Declares `RoomRelay` as a Durable Object with SQLite storage.                                                                        |

After changing `wrangler.jsonc`, run `npm run types:worker` to regenerate `worker-configuration.d.ts`.

## The free plan and its daily quotas

The relay is sized to live within the free plan. These are the daily quotas the code refers to, as checked in the platform's documentation in November 2026; they reset at 00:00 UTC.

| Quota                   | Free daily amount |
| ----------------------- | ----------------- |
| Worker requests         | 100 000           |
| Durable Object requests | 100 000           |
| Rows read               | 5 million         |
| Rows written            | 100 000           |

An incoming WebSocket message counts as one twentieth of a request, and requests for static files do not invoke the Worker. Check the current figures before relying on them.

When a quota is used up, the interface says so and tells when service resumes. See [Operations](/en/operations/#when-the-daily-quota-is-reached).

## After the first deployment

None of this has been done yet: the project has not been deployed publicly at the time of writing. On the public address, check at least that:

1. the security headers are served on every route: `/`, a room address `/r/<roomId>` (served by the fallback to `index.html`), `/api/health`, and a refused `/ws/` request;
2. `GET /api/health` answers `{"status":"ok"}`;
3. a WebSocket upgrade from a foreign `Origin` is refused with 403;
4. a full journey works in two tabs: create a room, exchange messages, open the server view;
5. the "Data and privacy" page shows the contact line;
6. the WebSocket connects in Safari as well as in Chromium and Firefox.
