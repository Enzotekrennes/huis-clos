---
title: Operations
description: What to watch once the app is online, how to tell a quota from an outage, what visitors see in each case, and how to change the project without breaking it.
---

Once deployed, the app runs by itself. There is no database to back up, no secret to rotate and no scheduled job. What can happen falls into three cases: the daily quota is reached, the relay is unreachable, or a room has expired.

## What to check first

One request tells whether the relay is in service:

```bash
curl https://<your-address>/api/health
```

| Answer                                       | Meaning                                                                                                 |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 200 `{"status":"ok"}`                        | The Worker runs and the relay answered it.                                                              |
| 503 `{"status":"quota-exceeded"}`            | A free daily quota is used up. The response carries `Retry-After`, in seconds until the next 00:00 UTC. |
| 503 `{"status":"unavailable"}`               | The relay did not answer the Worker, for a reason it could not identify.                                |
| An error page of the platform with code 1027 | The account's daily limit of Worker requests is reached. The Worker does not run at all.                |

Each call costs one Durable Object request of the daily quota. Do not poll it in a loop; the page itself only asks after a failed connection.

## Logs

There is no alerting. What exists is the log of the Worker, kept by the platform (`observability.logs` in `wrangler.jsonc`). Each line is one JSON object with a level, an event name and a few non-sensitive fields.

| Event                          | Level | Meaning                                                                                                                                            |
| ------------------------------ | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `quota_exceeded`               | warn  | A free daily quota stopped the relay; `stage` or `route` says where.                                                                               |
| `relay_call_failed`            | error | The Worker could not call the relay, for another reason than a quota.                                                                              |
| `frame_rejected`               | warn  | A frame was refused; `code` is the error code sent back.                                                                                           |
| `frame_failed`                 | error | The relay failed while handling a frame; `frameType` and `errorName` say which.                                                                    |
| `connection_refused`           | warn  | A connection was refused: too many open, or too many new ones in the window.                                                                       |
| `connections_closed`           | info  | Connections that did not authenticate in time were closed; `count` says how many.                                                                  |
| `socket_error`                 | warn  | A socket failed.                                                                                                                                   |
| `room_purged`                  | info  | A room was purged.                                                                                                                                 |
| `purge_failed`, `alarm_failed` | error | A purge or an alarm handler failed. The purge is tried again at the next entry into the room, and a failed alarm is scheduled again an hour later. |

A log line never contains a pseudo, a key, a payload, a room identifier or a network address. The automatic per-request log and the traces are off on purpose: keep them off, because the address of a room is what gives access to it.

A steady stream of `frame_rejected` with `RATE_LIMITED`, or of `connection_refused`, is the sign of a client that floods a room.

## When the daily quota is reached

The free plan has daily quotas that reset at 00:00 UTC.

**What visitors see.** The connection status says that the free relay has used up its quota for the day and gives the time the demo resumes, in local time. Messages already in the tab stay there. The page stops reconnecting, waits for the reset, and comes back by itself about a minute after it.

**What to do.** Nothing is broken: wait for the reset. If it happens often, look in the logs for a flood before raising any limit.

**How sure the diagnosis is.** The page says "quota" only on a recognised signal: the health body of the Worker, or the platform's error page identified by its code. The wording of the underlying platform error is not documented; if it differs from what the code expects, the visitor reads the generic message below instead. A quota is never announced by mistake.

## When the relay is unreachable

**What visitors see.** "The relay is unreachable." The page retries by itself with a growing delay, eight times over about two minutes, then pauses. It tries again when the visitor asks, when the tab comes back to the foreground or when the network comes back.

**What to do.**

1. Call `/api/health` as above.
2. If it answers `ok`, the relay is fine: the problem is between the visitor and the platform.
3. If it answers `unavailable`, read the logs for `relay_call_failed`, `frame_failed` or `purge_failed`.
4. If nothing answers, check the status of the hosting platform and the last deployment.

## Rooms and their data

- A room and everything in it are erased 24 hours after the last activity of an authenticated participant. Visitors who come back afterwards see "Room expired" and can create a new one.
- A message waiting for an offline recipient is kept until that recipient acknowledges it, or until the room is purged, whichever comes first.
- The relay never holds anything that needs a backup: only public keys and ciphertext that are meant to disappear.
- What a visitor's browser holds (private keys, history) is out of reach of the operator. A visitor erases it with "Leave the room" or by clearing the site data.

A room holds three participants at most. A fourth visitor sees "Room full" and is invited to create another room.

## Changing things safely

| If you change…                                                   | Then…                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A value in `src/shared/limits.ts`                                | The page and the relay share it, so both follow. Deploy them together, which a normal deployment does. Read the comment of the constant first: several values are sized against a quota or against another constant.                                                |
| The security headers                                             | Edit `src/shared/security-headers.ts` **and** `public/_headers`. A test fails when they differ.                                                                                                                                                                     |
| `wrangler.jsonc`                                                 | Run `npm run types:worker`. Leave the per-request log and the traces off.                                                                                                                                                                                           |
| The `name` of the Worker                                         | The public address changes.                                                                                                                                                                                                                                         |
| The tables of the relay                                          | Rooms live 24 hours at most, and the schema is created with `IF NOT EXISTS`: a changed table definition does not apply to a room that already exists.                                                                                                               |
| The stores of the browser database                               | Increase `KEYSTORE_DATABASE_VERSION` and extend the upgrade function, which only adds what is missing.                                                                                                                                                              |
| Anything in `src/protocol/`, a derivation label or a wire format | Two tabs must run the same values, and the published test vectors change. Regenerate them deliberately, as `test-vectors/README.md` describes, and review the diff.                                                                                                 |
| A text of the interface                                          | Change both dictionaries. A key missing in one of them does not compile.                                                                                                                                                                                            |
| The name of the project                                          | It appears in derivation labels, storage keys and the name of the Worker. Renaming is cheap before the first deployment and costly after it: test vectors must be regenerated, what browsers stored under the old keys is no longer found, and the address changes. |

Before any deployment, run `npm run lint`, `npm run typecheck`, `npm test` and `npm run test:e2e`.

## Keeping this documentation up to date

- The guides are Markdown files under `documentation/src/content/docs/en/`, each translated under `fr/` with the same file name. Edit the English page first, then the French one. `documentation/glossary.md` fixes the French terms.
- The API reference is generated from the TSDoc comments of the code. If a reference page is wrong, fix the comment.
- `npm run build` in `documentation/` fails on a broken internal link. `npm run check:translations` lists the English pages that have no French counterpart.
