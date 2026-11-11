/**
 * Every text shown by the interface, in English, grouped by the same
 * sections as the French dictionary.
 *
 * Exposes `STRINGS_EN`, typed as `AppStrings` so the compiler rejects a
 * missing or extra key against the French dictionary (`strings.fr.ts`).
 * Written as natural English rather than a word-for-word copy of the French.
 */
import type { RejectionReason } from '../features/conversation/index.ts';
import type { LanguageToggleStrings } from '../features/i18n/index.ts';
import type { PedagogyStrings } from '../features/pedagogy/index.ts';
import type { ServerViewStrings } from '../features/server-view/index.ts';
import type { KeyTheftStrings } from '../features/key-theft/index.ts';
import type { VerificationStrings } from '../features/verification/index.ts';
import type { AppStrings, PrivacyStrings } from './strings.fr.ts';

/** Privacy policy of the hosting platform, linked from the "Data and privacy" page. */
const HOST_PRIVACY_POLICY_URL = 'https://www.cloudflare.com/privacypolicy/';

/**
 * English home page of the French data protection authority (CNIL). Its
 * complaint page has no stable English address: the English path serves the
 * French page, so the link leads to the English home of the site instead.
 */
const CNIL_HOME_URL_EN = 'https://www.cnil.fr/en';

/**
 * Texts of the "Data and privacy" page, saying the same things as the
 * French page, statement for statement.
 */
const PRIVACY: PrivacyStrings = {
  link: 'Data and privacy',
  title: 'Data and privacy',
  lede: 'What the demo records, where, for how long, and why.',
  back: 'Back to the demo',
  opensNewTab: '(opens in a new tab)',
  controller: {
    title: 'Who is responsible',
    paragraphs: [
      [
        'Enzo Monnier, author of this educational demonstration. It is a personal project, with no commercial purpose.',
      ],
    ],
  },
  relay: {
    title: 'What the relay receives and keeps',
    intro:
      'The relay is the server that passes messages between the tabs of a room. For each participant, it records:',
    items: [
      'the pseudo chosen on entering the room, and the time of registration;',
      'their role, participant or intruder, and, for the intruder, the participant it impersonates;',
      'their public keys: identity key, signed prekey and its signature, one-time prekeys;',
      'the encrypted envelopes waiting for their recipient, with the pseudo of the sender, that of the recipient and the time of arrival.',
    ],
    paragraphs: [
      [
        'It never receives the text of the messages: each message is encrypted in your tab before it is sent, and the relay holds no private key.',
      ],
      [
        'A one-time prekey is deleted as soon as it is handed to a correspondent. An envelope is deleted as soon as its recipient acknowledges it; the relay then keeps nothing of it, not even its identifier.',
      ],
      [
        'Everything else, pseudos and public keys included, is erased with the room about 24 h after a participant last exchanged with the relay. An expired room is never served again. If a free quota of the host prevents the erasure, it is tried again, but it may then wait for the next visit to the room.',
      ],
      [
        'The other participants of the room receive, in the server view, your pseudo, your public keys, your registration time, whether you are online and, for each encrypted message waiting, its sender, its recipient, its time and the start of its ciphertext. If one of them takes the intruder role, the relay, in a malicious mode announced to everyone, hands them the encrypted messages meant for their target. Choose a pseudo that does not identify you.',
      ],
    ],
  },
  browser: {
    title: 'What stays in your browser',
    paragraphs: [
      [
        'Your private keys, the state of your sessions and the plaintext history of your messages are saved in the local storage of the site (IndexedDB). They are never sent and stay there with no time limit, until you erase them.',
      ],
      [
        'The tab also keeps, until it is closed (sessionStorage), the room and the pseudo it plays, whether teaching mode is on and, for the intruder, its target. The chosen language is kept in localStorage.',
      ],
      [
        '“Leave the room” erases the keys, sessions and history of this pseudo in this room from this browser. To erase everything, delete the data of this site in the settings of your browser.',
      ],
    ],
  },
  host: {
    title: 'The host',
    paragraphs: [
      [
        'The site and the relay are hosted by Cloudflare. As such, Cloudflare processes your IP address and the technical data of the connection.',
      ],
      [
        'The relay itself does not record your IP address. The lines the code of the relay writes to its logs hold only event names, error codes and counts: no pseudo, no key, no room identifier. The automatic log of each request is switched off.',
      ],
      [
        'Cloudflare is an American company: this data may be processed outside the European Union, in particular in the United States. Its ',
        { text: 'privacy policy', href: HOST_PRIVACY_POLICY_URL },
        ' describes the safeguards it applies to these transfers, and what it keeps, where and for how long.',
      ],
    ],
  },
  absent: {
    title: 'What does not exist',
    paragraphs: [
      [
        'No account, no cookie set by the site, no audience measurement, no tracker. The fonts are served by the site itself, and its Content Security Policy (CSP) forbids the browser to load anything from another domain.',
      ],
    ],
  },
  purpose: {
    title: 'Why this data',
    paragraphs: [
      [
        'It is used only to run the demonstration: publish the public keys and pass the encrypted messages between the participants of a room. Legal basis: the legitimate interest of the author in showing how end-to-end encryption works.',
      ],
    ],
  },
  rights: {
    title: 'Your rights',
    paragraphs: [
      [
        'You may ask for access to your data, for its correction, its erasure or the restriction of its processing, and object to its processing.',
      ],
    ],
    contactIntro: 'To exercise these rights, write to the author.',
    contactLabel: 'Contact:',
    after: [
      [
        'In practice, the data of the relay erases itself about 24 h after a participant last exchanged with the relay, and the data in your browser is erased from its settings.',
      ],
      [
        'You may also lodge a complaint with the ',
        { text: 'CNIL', href: CNIL_HOME_URL_EN },
        ', the French data protection authority.',
      ],
    ],
  },
};

/** Texts of the language selector. */
const LANGUAGE: LanguageToggleStrings = {
  legend: 'Interface language',
  codes: { fr: 'FR', en: 'EN' },
  names: { fr: 'Français', en: 'English' },
};

/** Why a received envelope was refused, one sentence per engine code. */
const REJECTIONS: Readonly<Record<RejectionReason, string>> = {
  INVALID_PAYLOAD: 'the envelope does not follow the expected format.',
  NO_SESSION: 'there is no session with this sender.',
  SESSION_SUPERSEDED: 'it belongs to a session dropped after both sides opened one at once.',
  INVALID_PLAINTEXT: 'the decrypted message does not follow the expected format.',
  INVALID_INPUT: 'the session-opening header is invalid.',
  INVALID_PREKEY_SIGNATURE: 'the prekey signature does not match.',
  INVALID_PUBLIC_KEY: 'a public key in the header is unusable.',
  UNKNOWN_SIGNED_PREKEY: 'it targets a signed prekey this tab does not know.',
  UNKNOWN_ONE_TIME_PREKEY: 'it targets a one-time prekey already used or unknown.',
  AUTHENTICATION_FAILED: 'authentication failed, the message was tampered with.',
  DUPLICATE_MESSAGE: 'it had already been received once: this second copy is not decrypted.',
  INVALID_HEADER: 'the message header is invalid.',
  TOO_MANY_SKIPPED_MESSAGES: 'too many messages are missing before this one.',
  SENDING_CHAIN_NOT_READY: 'the key chain was not ready.',
  CHAIN_EXHAUSTED: 'the key chain is exhausted.',
  INVALID_RATCHET_KEY: 'the Diffie-Hellman key in the header is unusable.',
  INVALID_STATE: 'the session state is inconsistent.',
};

/** Texts of the teaching mode. */
const PEDAGOGY: PedagogyStrings = {
  toggle: 'Teaching mode',
  locations: {
    secret: 'Secret · stays in the tab',
    relay: 'Sent to the relay',
    held: 'Held · not sent to the relay yet',
    pending: 'Waiting · not sent to the relay yet',
  },
  erased: 'Secret erased on reload',
  showFull: 'Show the whole value',
  copy: (label) => `Copy the value “${label}”`,
  copied: 'Value copied.',
  describe: (label, bytes, start) => `${label}, ${bytes} bytes, starts with ${start}`,
  message: {
    summaryEncrypted: 'How this message was encrypted',
    summaryDecrypted: 'How this message was decrypted',
    summaryRejected: 'Why this message was rejected',
    chainKey: (chain, messageNumber) =>
      chain === 'sending'
        ? `Sending chain key no. ${messageNumber}`
        : `Receiving chain key no. ${messageNumber}`,
    skippedKey: (messageNumber) => `Message key no. ${messageNumber}, set aside`,
    header: 'Header',
    ciphertext: (bytes) => `Ciphertext · XChaCha20-Poly1305 · ${bytes} bytes`,
    headerFields: {
      dh: 'ratchet public key of the sender',
      pn: 'length of their previous sending chain',
      n: 'number of the message in its chain',
    },
    explain: {
      encryptFirst: (peer) =>
        `First message of the session: the sending chain comes from the X3DH secret. Chain key no. 0 produced the key of this single message, then moved one step forward: the session state keeps only the new one. The header also carries the public keys ${peer} needs to recover the secret.`,
      encryptNewChain: (peer) =>
        `${peer} wrote with a new ratchet key: this tab then drew a new Diffie-Hellman key pair, hence a brand-new sending chain. Chain key no. 0 produced the key of this single message, then moved one step forward: the session state keeps only the new one.`,
      encrypt: (messageNumber) =>
        `Chain key no. ${messageNumber} produced the key of this single message, then moved one step forward: the session state keeps only the new one. The text is encrypted with XChaCha20-Poly1305, which also authenticates the header.`,
      decryptFirst: (peer) =>
        `First message from ${peer}: this tab first recovered the X3DH secret, then the receiving chain gave the key of this message. The header and the ciphertext were authenticated before anything was shown.`,
      decryptRatchet: (peer, messageNumber) =>
        `${peer} switched to a new Diffie-Hellman key pair: this tab moved its root key forward, opened a new receiving chain and drew a fresh pair of its own for its next reply. Chain key no. ${messageNumber} gave the key of this message.`,
      decryptSkipped: (messageNumber) =>
        `This message arrived after a newer one: its key (no. ${messageNumber}) had been set aside at that moment. It was used once, then the session state dropped it.`,
      decrypt: (messageNumber) =>
        `Receiving chain key no. ${messageNumber} gave the key of this message; the header and the ciphertext were authenticated. The session state does not keep that key.`,
      skippedStored: (count) =>
        `Earlier messages have not arrived yet: ${count} message key(s) were set aside to decrypt them when they do.`,
      rejected: (reason) =>
        `This message was rejected: ${reason} No text was produced and the session state did not change.`,
      noTrace: 'No encryption trace is available for this message.',
      erased:
        'The page was reloaded since: the secrets of this message (keys) were erased from this tab. Only its public part, the one the relay saw, was kept.',
    },
  },
  session: {
    pill: (peer, time) => `Session opened with ${peer} · X3DH · ${time}`,
    summary: 'How the session was opened',
    explainInitiator: (peer, exchanges) =>
      `${peer} may have been offline: this tab took their bundle of public keys from the relay, checked the signature of their prekey, then combined ${exchanges} Diffie-Hellman exchanges. The resulting secret never travels: ${peer} computes it on their side.`,
    explainRecipient: (peer, exchanges) =>
      `${peer} opened the session with their first message, whose header carried their public keys. This tab redid the ${exchanges} Diffie-Hellman exchanges with its own private keys and found the same secret, which never travelled.`,
    signature: (recipient) =>
      `Signature of the prekey of ${recipient} checked against their identity key.`,
    exchanges: {
      dh1: (a, b) => `identity of ${a} × signed prekey of ${b}`,
      dh2: (a, b) => `ephemeral of ${a} × identity of ${b}`,
      dh3: (a, b) => `ephemeral of ${a} × signed prekey of ${b}`,
      dh4: (a, b) => `ephemeral of ${a} × one-time prekey of ${b}`,
    },
    memoryCopy:
      'To show them to you, the demo keeps a copy of the secrets of this session and of its messages in the memory of this tab; reloading the page erases it. The session state itself keeps only the keys it still needs.',
    sharedKey: 'Shared secret SK',
    sharedKeyFormula: 'HKDF(DH1 ‖ DH2 ‖ DH3 [‖ DH4])',
  },
  turn: {
    title: (who) => `New Diffie-Hellman keys: turn of ${who}`,
    explain:
      'A new key pair was drawn and mixed into the root key: the keys of the next messages cannot be computed from the previous ones.',
  },
  capricious: {
    title: 'Capricious network',
    explain:
      'Hold your encrypted messages in this tab, then release them in any order or lose one: the correspondent puts the messages back in order using the number in the header.',
    toggle: 'Hold my messages',
    empty: 'Nothing held. Write some messages: they will wait here.',
    held: (position, peer) => `Held no. ${position} · to ${peer}`,
    release: 'Release',
    drop: 'Lose',
    releaseLabel: (text) => `Release “${text}”`,
    dropLabel: (text) => `Lose “${text}”`,
  },
};

/** Texts of the server view panel. */
const SERVER_VIEW: ServerViewStrings = {
  title: 'Server view',
  subtitle: 'Read from the relay’s tables, abridged. No message in plaintext.',
  room: (shortId) => `room ${shortId}`,
  collapse: 'Collapse the server view',
  expand: 'Expand the server view',
  sections: {
    participants: 'Participants and public keys',
    envelopes: (total) => `Pending envelopes (${total})`,
    journal: 'Relayed frames',
  },
  participant: {
    identity: 'identity',
    signedPrekey: (id) => `signed prekey no. ${id}`,
    oneTimeStock: (count) => `${count} one-time prekeys in stock`,
    intruder: 'intruder',
  },
  envelope: {
    size: (bytes) => `${bytes} B`,
    previewCut: (characters) => `preview: first ${characters} characters`,
    truncated: (shown, total) => `The ${shown} most recent out of ${total}.`,
  },
  empty: {
    participants: 'The relay holds nothing yet. Enter the room to publish your public keys.',
    envelopes: 'No pending envelope.',
    journal: 'No frame relayed since the panel opened.',
  },
  loading: 'Connecting to the relay…',
  stale: 'Last known state, waiting for an up-to-date view.',
  errors: {
    'relay-unreachable':
      'Relay unreachable. The view will come back once the connection to the relay is restored.',
    'relay-closed': 'Connection to the relay closed: the view is no longer updated.',
    'snapshot-timeout': 'The relay did not send the state of its tables in time.',
    quota: (resume) =>
      `Daily free limit of the relay reached: the view will come back when the demo resumes, at ${resume}.`,
    retry: 'Try again',
  },
  malicious: (target) =>
    `Malicious mode: the relay serves the intruder's keys instead of those of ${target} and diverts the envelopes addressed to them.`,
  events: {
    participantRegistered: (pseudo, keys) =>
      `registered ${pseudo} · identity, signed prekey, ${keys} one-time prekeys`,
    intruderRegistered: (pseudo) => `registered ${pseudo} · role intruder`,
    prekeysAdded: (pseudo, count) => `${pseudo} · +${count} one-time prekeys`,
    bundleServed: (target, requester, prekeyId) =>
      prekeyId === null
        ? `bundle of ${target} handed to ${requester} · stock empty`
        : `bundle of ${target} handed to ${requester} · key no. ${prekeyId} deleted`,
    bundleSubstituted: (intruder) => `· replaced by the bundle of ${intruder}`,
    identityServed: (target, requester) => `identity key of ${target} handed to ${requester}`,
    identitySubstituted: (intruder) => `· replaced by that of ${intruder}`,
    impersonationStarted: (intruder, target) =>
      `malicious mode · ${intruder} impersonates ${target}`,
    envelopeStored: (sender, recipient, bytes) => `envelope ${sender} › ${recipient} ${bytes} B`,
    envelopeDelivered: (recipient, id) => `delivered to ${recipient} ${id}`,
    envelopeRedirected: (addressedTo) => `· diverted, addressed to ${addressedTo}`,
    envelopeAcknowledged: (recipient, id) => `ack ${recipient} ${id} · deleted`,
    connectionOpened: (pseudo, firstTime) =>
      firstTime ? `${pseudo} connected · registration` : `${pseudo} connected · reconnection`,
    connectionClosed: (pseudo) => `${pseudo} disconnected`,
    roomActivity: 'room activity recorded',
    roomPurged: 'room purged · tables deleted',
  },
};

/** Texts of the identity verification. */
const VERIFICATION: VerificationStrings = {
  title: (peer) => `Safety number with ${peer}`,
  numberLabel: 'Safety number, 12 groups of 5 digits',
  status: {
    unverified: 'Not verified',
    verified: 'Verified',
    'key-changed': 'Key changed',
    mismatch: 'Mismatch',
  },
  open: (peer, status) => `Safety number with ${peer}: ${status}. Open the comparison`,
  menuItem: 'Safety number',
  close: 'Close',
  instruction: (peer) =>
    `Compare this number with the one shown in ${peer}'s tab, out loud or side by side. If they are identical, nobody slipped in between you.`,
  preview: (peer) =>
    `No message has been exchanged yet: this number is computed with the key the relay announces for ${peer}. It can already be compared.`,
  needsSession:
    'Marking as verified applies to the key of an open session: it becomes possible after the first message.',
  lookingUp: (peer) => `Asking the relay for ${peer}'s identity key…`,
  lookupFailed: 'The relay did not answer: the number cannot be computed yet.',
  notRegistered: (peer) => `${peer} is not registered in this room: there is no number to compare.`,
  waitingForKeys: 'Loading your keys…',
  retry: 'Try again',
  verifiedText: (peer) =>
    `You compared this number with ${peer}'s. If ${peer}'s identity key changes, this status turns to "key changed" and an alert shows.`,
  actions: {
    markVerified: 'Identical: mark as verified',
    markNewVerified: 'Identical: mark the new number as verified',
    theyDiffer: 'They differ',
    compareAgain: 'Compare again',
    unverify: 'Remove verification',
  },
  mismatch: {
    title: 'The two numbers differ',
    text: (peer) =>
      `The key received for ${peer} is not theirs: someone in between may have swapped it. Send nothing more in this conversation.`,
    why: 'Why?',
    whyText:
      "Each tab computes the number from its own identity key and the one it received for the other. If the relay handed one of you a third party's key, the two computations no longer use the same keys and the numbers differ. That third party can read what you send it, but cannot make the numbers match without your correspondent's private key.",
  },
  keyChanged: {
    title: (peer) => `${peer}'s identity key changed`,
    text: (peer) =>
      `The number you verified no longer matches: ${peer} has used another identity key since. The conversation is no longer verified.`,
    previous: 'Previously verified number',
    current: 'New number',
    steps: (peer) => [
      `Compare the new number with the one shown in ${peer}'s tab.`,
      `If they are identical, ${peer} only changed keys (new device, erased data): mark the new number as verified.`,
      'If they differ, someone stands between you: send nothing more.',
    ],
    banner: (peer) =>
      `The safety number verified with ${peer} no longer matches their key. Compare the new number before writing.`,
    compare: 'Compare the new number',
  },
  notices: {
    'key-replaced':
      'The key changed during the comparison: nothing was recorded. Compare the number shown now.',
    'no-session': 'No open session: there is nothing to mark yet.',
    failed: 'Recording failed: nothing changed. Try again.',
  },
};

/** Texts of the key-theft simulation. */
const KEY_THEFT: KeyTheftStrings = {
  steal: 'Simulate a key theft',
  stop: 'End the theft simulation',
  disabledReason: (peer) =>
    `No session open with ${peer}: there is no state to copy yet. Send or receive a first message.`,
  disabledNoPeer: 'Nobody else is in the room: there is no session state to copy.',
  dialog: {
    title: 'Simulate a key theft?',
    body: (peer) => [
      `This tab will copy the current state of your session with ${peer}: chain keys, ratchet private key, message keys set aside. Actually stealing the device would also hand over your identity keys and the plaintext history stored in this browser.`,
      'With that copy, the attacker will then try to decrypt every message of the conversation, past and future. Each message will show the outcome of that attempt.',
      'Nothing is sent or stored: the copy stays in the memory of this tab and your real session is not changed.',
    ],
    cancel: 'Cancel',
    confirm: 'Copy the state and simulate',
  },
  banner: {
    title: (time) => `Key theft simulated at ${time}`,
    holds: (peer, time) =>
      `The attacker holds a copy of the state of your session with ${peer}, taken at ${time}: chain keys, ratchet private key, message keys set aside. Each message shows what it reads with that copy, after a real decryption attempt.`,
    otherPeer: (peer) => `The marks show in the conversation with ${peer}.`,
    countsCaption: 'Messages by outcome, before and after the theft',
    before: 'Before the theft',
    after: 'After the theft',
    readable: 'Readable',
    unreadable: 'Unreadable',
    notEvaluated: 'Not evaluated',
  },
  separator: (time) => `Key theft simulated · ${time}`,
  tags: {
    readable: 'Readable by the attacker',
    unreadable: (short) => `Unreadable: ${short}`,
    notEvaluated: 'Not evaluated',
  },
  recovered: 'Text recovered by the attacker',
  quote: (text) => `"${text}"`,
  unreadable: {
    MESSAGE_KEY_ERASED: {
      short: 'before the theft',
      sentence: 'Its key had already been used and erased before the theft.',
    },
    CHAIN_CLOSED_BEFORE_THEFT: {
      short: 'before the theft',
      sentence: 'Its whole key chain had been closed and erased before the theft.',
    },
    RATCHET_KEY_AFTER_THEFT: {
      short: 'keys renewed',
      sentence:
        'It is protected by a ratchet key created after the theft: the copy does not hold it.',
    },
    AUTHENTICATION_FAILED: {
      short: 'altered envelope',
      sentence: 'Decryption failed authentication: altered or forged envelope.',
    },
    TOO_MANY_SKIPPED_MESSAGES: {
      short: 'too far in its chain',
      sentence: 'It is too far in its chain: too many intermediate keys would have to be derived.',
    },
    INVALID_HEADER: {
      short: 'invalid header',
      sentence: 'Its header is invalid: there is nothing to try.',
    },
  },
  notEvaluated: {
    NO_PAYLOAD: 'Envelope rejected by this tab, which keeps none of its bytes: nothing to try.',
    INVALID_PAYLOAD: 'The bytes kept do not follow the envelope format: nothing to try.',
    INVALID_PLAINTEXT: 'Decryption succeeded, but the content is not a message: no text to show.',
  },
  recovery: {
    victimTitle: 'You send under a new ratchet key',
    victimText: (peer) =>
      `From here on the attacker no longer reads your messages. Those ${peer} writes before receiving this one stay readable.`,
    peerTitle: (peer) => `${peer} received your new key`,
    peerText: (peer) =>
      `${peer} answers under their own new ratchet key: from here on the attacker reads nothing, in either direction.`,
  },
  trace: {
    summary: 'How the attacker tried to read this message',
    explainRead: 'A key of the stolen copy leads to the key of this message: decryption succeeded.',
    explainFailed: (reason) => `Attempt failed. ${reason}`,
    header: 'Header seen on the relay',
    heldKey: (number) => `Key of message no. ${number}, already recovered`,
    victimCopy: (decrypted) =>
      decrypted
        ? 'Message decrypted with the copy of your state.'
        : 'The copy of your state does not decrypt this message.',
    sendingChain: (same, first, number) =>
      same
        ? first === null
          ? `Message no. ${number} belongs to the stolen sending chain.`
          : `Message no. ${number} belongs to the stolen sending chain, which still yields keys from no. ${first}.`
        : `Message no. ${number} does not belong to the stolen sending chain.`,
    stolenRatchetKey: 'Ratchet key of the stolen chain',
    headerRatchetKey: 'Ratchet key of the header',
    messageKey: (number) => `Key of message no. ${number}, derived by the attacker`,
    ciphertext: (bytes) => `Ciphertext · ${bytes} bytes`,
  },
};

/** The English dictionary. */
export const STRINGS_EN: AppStrings = {
  app: {
    name: 'Huis clos',
    homeLink: 'Huis clos, back to the home page',
  },

  documentTitle: {
    home: 'Huis clos',
    room: 'Room · Huis clos',
    chatControl: 'Chat Control and end-to-end encryption · Huis clos',
    privacy: 'Data and privacy · Huis clos',
    invalidRoom: 'Invalid room link · Huis clos',
    error: 'Page not found · Huis clos',
  },

  disclaimer: {
    text: 'Educational project, not audited: do not use it for sensitive conversations.',
    short: 'Educational project, not audited.',
    title: 'Educational project, not audited',
    details:
      'The protocol follows the Signal model (X3DH and Double Ratchet) with well-known primitives, but nobody has audited it. Do not use it for sensitive conversations.',
  },

  language: LANGUAGE,

  chatControl: {
    link: 'Chat Control and end-to-end encryption',
    title: 'Chat Control and end-to-end encryption',
  },

  privacy: PRIVACY,

  home: {
    title: 'An end-to-end encrypted messenger, built to be read.',
    lede: 'Open a room in two tabs, write as Alice and Bob, and watch what the server sees go by: public keys and noise.',
    create: 'Create a room',
    howTo: 'Create a room, then open its link in a second tab: one tab plays Alice, the other Bob.',
    showcase: {
      title: 'What the demo shows',
      perMessageKey: {
        title: 'One key per message',
        text: 'Teaching mode shows the chain key, the header and the ciphertext of every message, with one sentence to read them.',
      },
      serverView: {
        title: 'What the server sees',
        text: 'The server view shows, read from the relay’s tables, the names, public keys and encrypted envelopes it keeps and forwards. No message in plaintext ever goes through it.',
      },
      verify: {
        title: 'Verify, then attack',
        text: 'Compare your safety numbers, let an intruder step in, simulate a key theft.',
      },
    },
    footer: {
      license: 'Source code under the MIT license',
      privacy: 'No trackers, no accounts',
    },
  },

  join: {
    createdStep: 'Room created',
    linkStep: 'Room link',
    linkLabel: 'Room link',
    linkHelp:
      'Open this link in a second tab to play the other person. The room is erased after 24 h without activity.',
    copy: 'Copy link',
    copied: 'Link copied.',
    copyFailed: 'Cannot copy: select the link and copy it.',
    pseudoStep: 'Who are you in this tab?',
    alice: { title: 'Alice', description: 'Opens the conversation' },
    bob: { title: 'Bob', description: 'May be offline at first' },
    other: { title: 'Other name', description: 'Your own choice' },
    customLabel: 'Your name',
    customHint: '1 to 24 characters: unaccented letters, digits, hyphen or underscore.',
    errors: {
      empty: 'Enter a name.',
      tooLong: (max: string) => `This name is too long: ${max} characters at most.`,
      invalid:
        'This name contains a character that is not allowed: use unaccented letters, digits, a hyphen or an underscore.',
      taken: (pseudo: string) =>
        `“${pseudo}” is already in use in this room, by someone else or in another tab of this browser. Choose another name.`,
      reserved: (pseudo: string) =>
        `“${pseudo}” is reserved for the intruder. Choose another name, or take the intruder role in the advanced section.`,
    },
    intruder: {
      section: 'Advanced role: the intruder',
      title: 'Intruder',
      description: 'Stands between two participants, with the announced help of the relay',
      pseudo: 'Intruder',
      targetLegend: 'Which participant does the intruder impersonate?',
      otherTarget: 'Another participant',
      targetLabel: 'Pseudo of the target',
      targetHint: 'A participant already in the room.',
      selfTarget: 'The intruder cannot aim at itself: choose a participant already in the room.',
      theTarget: 'the target',
      consequencesTitle: 'What it sets off',
      consequences: (target: string) => [
        'The relay switches to its malicious mode, announced to every participant.',
        `It hands the intruder's public keys to anyone asking for those of ${target}.`,
        `${target} receives nothing more: the messages meant for them arrive in this tab.`,
        'The room stays in this state until it is purged.',
      ],
      refusals: {
        INVALID_INTRUDER_TARGET: (_pseudo: string, target: string) =>
          `"${target}" is not registered in this room: the target must have entered before the intruder. Pick a participant who is there.`,
        INTRUDER_ALREADY_PRESENT: () =>
          'This room already has its intruder: there can be only one. Enter as a participant.',
        ROLE_MISMATCH: (pseudo: string) =>
          `"${pseudo}" is already registered in this room with another role or another target, and the relay never changes a role. Take the original target back, or enter as a participant.`,
      },
    },
    enter: (pseudo: string) => `Enter as ${pseudo}`,
    enterGeneric: 'Enter the room',
    keysHelp: 'Your keys are generated in this tab. Only the public keys go to the relay.',
    progress: {
      starting: 'Generating your keys in this tab…',
      connecting: 'Publishing your public keys on the relay…',
      waiting: 'Waiting for the relay…',
    },
  },

  pedagogy: PEDAGOGY,

  serverView: SERVER_VIEW,

  verification: VERIFICATION,

  keyTheft: KEY_THEFT,

  room: {
    youAre: 'You are',
    tabs: {
      label: 'Display',
      conversation: 'Conversation',
      server: 'Server view',
    },
    heading: (peer: string) => `Conversation with ${peer}`,
    headingAlone: 'Conversation room',
    peerPicker: {
      label: 'Correspondent',
      online: (peer: string) => `${peer}, online`,
      offline: (peer: string) => `${peer}, offline`,
      unknown: (peer: string) => `${peer}, presence unknown`,
    },
    intruder: {
      bandTitle: 'You are the intruder',
      bandText: (target: string) =>
        `The malicious relay hands you the keys and messages meant for ${target}. You read them with your own keys, but your safety numbers will match nobody's.`,
      unknownTarget: 'your target',
      presentTitle: (pseudo: string) => `An intruder is in the room: ${pseudo}`,
      presentText:
        "This is the announced demonstration, not a hidden attack: the relay, in its malicious mode, hands out the intruder's keys instead of a participant's and diverts their messages. Compare your safety numbers to see it.",
      compare: 'Compare the numbers',
      hide: 'Hide',
    },
    newMessage: {
      title: (peer: string) => `New message from ${peer}`,
      show: 'Show the conversation',
    },
    closed: {
      title: 'Room closed in this tab',
      text: 'This tab is no longer connected to the room. Your keys and history, unless they were erased, stay in this browser.',
    },
    crash: {
      title: 'This screen ran into an error',
      text: 'Some data of the room could not be displayed. Go back home, or, if the error comes back on every load, leave the room and erase the data of this tab.',
      leave: 'Leave the room and erase my data',
      failed: 'Erasing failed: nothing was deleted. Try again.',
    },
    presence: {
      online: (peer: string) => `${peer} online`,
      offline: (peer: string) => `${peer} offline`,
      unknown: (peer: string) => `${peer}: presence unknown`,
      alone: 'Alone in the room',
    },
    menu: {
      label: 'More options',
      leave: 'Leave the room',
    },
    leaveDialog: {
      title: 'Leave the room?',
      body: 'Your private keys, your sessions and the history of this room will be erased from this browser. This cannot be undone.',
      relayNote: 'The relay keeps your public keys until the room expires.',
      cancel: 'Cancel',
      confirm: 'Leave and erase',
      failed: 'Erasing failed: nothing was deleted. Try again.',
    },
    connection: {
      starting: 'Opening your keys in this tab…',
      connecting: 'Connecting to the relay…',
      reconnectingTitle: 'Connection to the relay lost',
      causes: {
        'connect-failed': 'The relay does not answer.',
        'handshake-failed': 'The connection to the relay did not complete.',
        'connection-lost': 'The connection to the relay was cut.',
      },
      retryIn: (seconds: string, attempt: string) =>
        `Retrying in ${seconds} s (attempt ${attempt}).`,
      unreachable: 'The relay is unreachable.',
      paused: 'Automatic attempts have stopped.',
      retry: 'Try again',
      retryNow: 'Try again now',
      quota: {
        title: 'Free daily limit reached',
        text: (resume: string) =>
          `The free relay has used up its quota for the day: the demo resumes at ${resume}. Your messages stay in this tab.`,
        resumesAt: (time: string) => `${time}, local time (00:00 UTC)`,
        resumesUtc: '00:00 UTC',
      },
      keepNote: 'Your messages stay in this tab and will leave once reconnected.',
      announce: {
        starting: 'Opening your keys.',
        connecting: 'Connecting to the relay.',
        online: 'Connected to the relay.',
        reconnecting: 'Connection to the relay lost, retrying automatically.',
        paused: 'Connection to the relay lost, automatic attempts stopped.',
        quota: 'Free daily limit of the relay reached.',
      },
    },
    backgroundError: {
      title: 'A background operation failed',
      text: 'No message is lost: the envelope involved will be delivered again. If this keeps happening, reload the page.',
      dismiss: 'Dismiss',
    },
    thread: {
      label: 'Messages',
      you: 'You',
      emptyTitle: 'No messages yet',
      emptyText: 'The first one will be encrypted before it leaves this tab.',
      peerOffline: (peer: string) => `${peer} is offline: your messages will wait on the relay.`,
      waitingTitle: 'Waiting for someone to talk to',
      waitingText:
        'Nobody else has entered this room yet. Open its link in a second tab and pick another name.',
    },
    message: {
      delivery: {
        pending: 'Waiting for the relay',
        held: 'Held before sending',
        sent: 'Sent',
        failed: 'Not sent',
      },
      failure: {
        dropped: 'the envelope was lost on the way.',
        'relay-refused': 'the relay refused the envelope.',
        'session-superseded':
          'it was encrypted in a dropped session; the correspondent cannot read it.',
        unknown: 'the reason was not kept.',
      },
      intercepted: (target: string) => `Intercepted, meant for ${target}`,
      unknownTime: 'unknown time',
      rejectedTitle: 'Message rejected.',
      rejectedBecause: (reason: string) => `Message rejected: ${reason}`,
      failedBecause: (reason: string) => `Not sent: ${reason}`,
      rejection: REJECTIONS,
      sessionContinues: 'No text is shown. The session goes on.',
    },
    composer: {
      label: (peer: string) => `Message to ${peer}`,
      placeholder: (peer: string) => `Write to ${peer}…`,
      labelNoPeer: 'Message',
      placeholderNoPeer: 'Waiting for someone to talk to…',
      send: 'Send',
      hint: 'Encrypted in this tab before it is sent.',
      keys: 'Enter sends, Shift + Enter starts a new line.',
      limit: (max: string) => `${max} bytes at most per message.`,
      counter: (used: string, max: string) => `${used} / ${max} bytes`,
      tooLong: (used: string, max: string) =>
        `Message too long: ${used} bytes out of ${max} allowed.`,
      noPeer: 'You can write as soon as someone else enters the room.',
      suspended: 'Sending suspended',
      suspendedHint: (resume: string) => `The relay resumes at ${resume}; nothing is lost.`,
      errors: {
        RELAY_OFFLINE:
          'The relay is unreachable: the first message needs the correspondent’s public keys. Try again once reconnected.',
        UNKNOWN_PEER: 'This correspondent is not registered in the room.',
        BUNDLE_REQUEST_FAILED:
          'The relay did not hand over the correspondent’s public keys. Try again.',
        INVALID_BUNDLE:
          'The correspondent’s public keys were refused (invalid signature). No message was sent.',
        MESSAGE_TOO_LONG: 'Message too long.',
        STORAGE_FAILED: 'Local storage refused to save. No message was sent.',
        INVALID_SENDING_TIME:
          'The clock of this device gives an impossible date: fix it, then send again. No message was sent.',
        generic: 'Sending failed. No message was sent.',
      },
    },
  },

  exit: {
    roomFull: {
      title: 'Room full',
      text: 'This room already holds the maximum number of participants. Create a new room to play the demo.',
    },
    roomExpired: {
      title: 'Room expired',
      text: 'The relay erased this room after 24 h without activity, along with the public keys and envelopes it held. Create a new room to start again.',
    },
    sessionReplaced: {
      title: 'Session opened in another tab',
      text: (pseudo: string) =>
        `${pseudo} connected from another tab of this browser, or after a reload. The relay accepts one connection per name, so this tab stepped back.`,
    },
    failed: {
      title: 'Cannot open your keys in this tab',
      text: 'The browser’s local storage (IndexedDB) refused access. Check that the site may store data, then try again.',
    },
    rejected: {
      title: 'The relay refused this tab',
      text: (code: string) => `The relay refused the identity of this tab (code ${code}).`,
    },
    actions: {
      home: 'Back to the home page',
      newRoom: 'Create a new room',
      resume: 'Resume in this tab',
      retry: 'Try again',
    },
  },

  errors: {
    invalidRoom: {
      title: 'Invalid room link',
      text: 'This link does not hold a valid room identifier. Check that it was copied in full, or create a new room.',
    },
    notFound: {
      title: 'Page not found',
      text: 'This address does not match any page of the demo.',
    },
    home: 'Back to the home page',
  },
};
