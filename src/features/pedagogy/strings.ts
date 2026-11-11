/**
 * Shape of the texts of the teaching mode. The texts themselves live in the
 * app dictionaries (`src/app/strings.fr.ts`, `strings.en.ts`); this feature
 * only declares what it needs, as `LanguageToggleStrings` does for i18n.
 *
 * Exposes `PedagogyStrings`. Numbers arrive already formatted for the
 * language. Every sentence describes what the protocol did, as the trace
 * shows it: the trace decides which sentence is used.
 */

/** Texts of the teaching mode, in one language. */
export interface PedagogyStrings {
  /** Label of the switch in the header. */
  readonly toggle: string;
  /** Where a value lives, as tag texts. */
  readonly locations: {
    /** A secret that never leaves the tab. */
    readonly secret: string;
    /** A value the relay receives, once it was sent. */
    readonly relay: string;
    /** A value for the relay, held in the tab by the capricious network. */
    readonly held: string;
    /** A value for the relay, waiting in the tab until the connection lets it leave. */
    readonly pending: string;
  };
  /** Shown instead of a secret erased after a reload. */
  readonly erased: string;
  /** Opens the full value of a long one. */
  readonly showFull: string;
  /**
   * Accessible name of the copy button.
   *
   * @param label - Name of the value.
   */
  readonly copy: (label: string) => string;
  /** Said after a copy. */
  readonly copied: string;
  /**
   * Spoken summary of a value instead of reading every character.
   *
   * @param label - Name of the value.
   * @param bytes - Its size in bytes.
   * @param start - Its first four hexadecimal characters.
   */
  readonly describe: (label: string, bytes: string, start: string) => string;

  /** Disclosure under each message. */
  readonly message: {
    readonly summaryEncrypted: string;
    readonly summaryDecrypted: string;
    readonly summaryRejected: string;
    /** Name of the chain key; `chain` is `sending` or `receiving`. */
    readonly chainKey: (chain: 'sending' | 'receiving', messageNumber: string) => string;
    /** Name of a message key set aside for a late message. */
    readonly skippedKey: (messageNumber: string) => string;
    readonly header: string;
    /** Name of the ciphertext with its algorithm and size. */
    readonly ciphertext: (bytes: string) => string;
    /** Meaning of the three header fields, read after their short names. */
    readonly headerFields: {
      readonly dh: string;
      readonly pn: string;
      readonly n: string;
    };
    /** Explanation sentences, one chosen from the trace. */
    readonly explain: {
      readonly encryptFirst: (peer: string) => string;
      readonly encryptNewChain: (peer: string) => string;
      readonly encrypt: (messageNumber: string) => string;
      readonly decryptFirst: (peer: string) => string;
      readonly decryptRatchet: (peer: string, messageNumber: string) => string;
      readonly decryptSkipped: (messageNumber: string) => string;
      readonly decrypt: (messageNumber: string) => string;
      readonly skippedStored: (count: string) => string;
      /** `reason` is the translated rejection reason. */
      readonly rejected: (reason: string) => string;
      readonly noTrace: string;
      readonly erased: string;
    };
  };

  /** Session opening (X3DH) at the top of a conversation. */
  readonly session: {
    readonly pill: (peer: string, time: string) => string;
    readonly summary: string;
    readonly explainInitiator: (peer: string, exchanges: string) => string;
    readonly explainRecipient: (peer: string, exchanges: string) => string;
    readonly signature: (recipient: string) => string;
    /**
     * Said once per session, while the secrets are still in the tab: the
     * protocol forgets used keys, but the demo keeps a copy of its traces in
     * the tab's memory (until a reload) to display them.
     */
    readonly memoryCopy: string;
    /** What each exchange combines; `a` opened the session, `b` answered it. */
    readonly exchanges: {
      readonly dh1: (a: string, b: string) => string;
      readonly dh2: (a: string, b: string) => string;
      readonly dh3: (a: string, b: string) => string;
      readonly dh4: (a: string, b: string) => string;
    };
    readonly sharedKey: string;
    readonly sharedKeyFormula: string;
  };

  /** Marker of a turn of the Diffie-Hellman ratchet. */
  readonly turn: {
    readonly title: (who: string) => string;
    readonly explain: string;
  };

  /** Capricious network, to show out-of-order delivery and loss. */
  readonly capricious: {
    readonly title: string;
    readonly explain: string;
    readonly toggle: string;
    readonly empty: string;
    /** List item heading; `position` counts from 1 in the order of writing. */
    readonly held: (position: string, peer: string) => string;
    readonly release: string;
    readonly drop: string;
    /** Accessible names of the buttons, naming the message. */
    readonly releaseLabel: (text: string) => string;
    readonly dropLabel: (text: string) => string;
  };
}
