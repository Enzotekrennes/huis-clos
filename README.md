# Huis clos

> **Educational project, not audited.** Do not use it for sensitive conversations. It exists
> to be read, run and understood, not to protect anyone.

A minimal end-to-end encrypted web messenger, built to show how the Signal model works: X3DH
to open a session, the Double Ratchet to give every message its own key, and a relay that only
ever stores public keys and ciphertext.

![Two tabs exchanging a message while the server view shows what the relay stores](docs/assets/demo.gif)

_En français : une messagerie web chiffrée de bout en bout, minimale et pédagogique. L'interface
est en français par défaut, avec un sélecteur vers l'anglais ; la documentation existe dans les
deux langues._

## What you can do with it

Open a room in two tabs, one for Alice and one for Bob, then:

1. Let each tab generate its keys in the browser and publish the public ones to the relay.
2. Have Alice write to Bob while Bob is offline: X3DH opens the session without him.
3. Exchange messages, each encrypted with a key that is used once.
4. Turn on the **teaching mode** to see, for every message, the chain key, the header and the
   ciphertext.
5. Open the **server view** to read what the relay stores and forwards: names, public keys and
   encrypted envelopes, read from its real tables.
6. Compare **safety numbers** to check that nobody sits in the middle, then let a third tab
   play the **intruder** with a relay that announces it has turned malicious.
7. **Simulate a key theft** and see which messages the copied session state can read, and
   which it cannot.

Two pages explain the context: one on what client-side scanning proposals such as Chat Control
would change in this model, one on the data the demo handles.

A public demo is not online yet. Until it is, run the project locally.

## How it works

![Protocol overview: X3DH key agreement followed by the Double Ratchet](docs/assets/protocol.svg)

- **Key agreement**: X3DH with a signed prekey and one-time prekeys.
- **Messages**: Double Ratchet, with a Diffie-Hellman ratchet step on each change of direction
  and a symmetric ratchet step on each message. Out-of-order, lost and replayed messages are
  handled and covered by property tests.
- **Primitives**: X25519, Ed25519, HKDF and HMAC with SHA-256, XChaCha20-Poly1305, all from
  the [noble](https://paulmillr.com/noble/) libraries. Nothing cryptographic is home-made.
- **Relay**: a Cloudflare Worker with one Durable Object per room. It stores a queued
  envelope until its recipient acknowledges it, keeps no trace of it afterwards, and erases
  the whole room 24 hours after the last activity.

Where it differs from Signal, on purpose:

- The identity key is an Ed25519 key converted to X25519 for Diffie-Hellman, instead of
  XEdDSA.
- Message headers are sent in clear; there is no header encryption.
- The signed prekey is never rotated, and private keys stay readable in the browser so that
  the teaching mode can display them.

## Documentation

The `documentation/` folder holds a documentation site in English and French: how the
protocol works step by step, what the relay sees, the architecture, the decisions and what
was set aside, the threat model, deployment and operations, and an API reference generated
from the comments of the code.

It is not published yet. To read it locally, install the dependencies of the project first
(the reference is generated from its sources), then those of the site, which needs Node.js
`>=22.23.4`:

```bash
npm ci
cd documentation
npm ci
npm run dev
```

## Run it locally

You need Node.js `^22.13.0` or `>=24`.

```bash
npm ci
npm run dev
```

Open the address Vite prints, create a room, and open its link in a second tab. The relay
runs locally inside the development server; no Cloudflare account is needed.

If the relay stops answering locally, stop the server, delete `.wrangler/state` and start again:
that folder only holds the rooms of your machine.

## Test it

```bash
npm run lint
npm run typecheck
npm test
```

The end-to-end journeys need the Chromium build of Playwright, installed once:

```bash
npx playwright install chromium
npm run test:e2e
```

The end-to-end suite builds the app and serves it on port 4173. Set `E2E_PORT` to use another
port. On a busy machine a journey may fail in isolation because the browser did not start in
time; run that spec again on its own.

`npm run assets:readme` records the GIF above again from the running app.

## Configuration

| Variable           | Required                 | Purpose                                                                                                                                                                  |
| ------------------ | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `VITE_CONTACT_URL` | Only before a deployment | Address where a visitor can reach whoever runs the demo, shown on the "Data and privacy" page. An `https:` or `mailto:` address. It is public: it ends up in the bundle. |

See `.env.example`. The application needs no secret.

## Deploy it

The relay and the page are served by the same Cloudflare Worker and fit in the free plan.
When the free daily limit is reached, the interface says so and tells when service resumes.

```bash
npm run check:deploy
npm run build
npx wrangler deploy
```

`check:deploy` refuses to go further while `VITE_CONTACT_URL` is missing or invalid. Before
announcing a deployment, check on the public address that the security headers are served on
every route and that the relay refuses a foreign origin.

## Data and privacy

- The relay receives names, public keys and encrypted envelopes. It never receives the text
  of a message and holds no private key.
- A delivered envelope is deleted on acknowledgement. A room, names and public keys
  included, is erased about 24 hours after its last activity.
- Private keys and the plaintext history stay in the browser, in IndexedDB, until the visitor
  leaves the room or clears the site data.
- No account, no cookie, no analytics, no third-party request. The host processes IP
  addresses as any host does; the relay does not record them.

The "Data and privacy" page of the application gives the full account.

## Known limits

- Not audited, and not meant to be: the code favours readability over hardening.
- Anyone who has the link of a room can join it. A room link is a secret.
- A replayed initial message without a one-time prekey can be forced by a malicious relay.
- Two tabs playing the same name in the same room can encrypt from the same state.
- If the host refuses writes because a free quota is exhausted, an expired room that nobody
  visits again may keep its data; it is never served again.
- The end-to-end tests run on Chromium only.

## Project layout

```
src/protocol/    X3DH, Double Ratchet, safety numbers, primitives, the key-theft attacker
src/features/    conversation engine, relay client, key store, teaching mode, server view…
src/app/         screens, routes and interface texts in French and English
src/shared/      frames, limits and security headers shared by the page and the relay
worker/          the relay: Cloudflare Worker and Durable Object
e2e/             end-to-end journeys
test-vectors/    deterministic vectors for X3DH and the Double Ratchet
```

## License

[MIT](LICENSE) © Enzo Monnier
