/**
 * Every text shown by the interface, in French, grouped by section of the
 * app: each screen or feature adds its own section next to the existing ones.
 *
 * Exposes `STRINGS_FR` and its type `AppStrings`, the shape the English
 * dictionary (`strings.en.ts`) must satisfy key for key. Texts that depend on
 * a value are functions of that value; numbers arrive already formatted for
 * the language. French typography is written here: a no-break space before
 * `: ; ! ?`, inside guillemets and between a number and its unit, a
 * typographic apostrophe.
 */
import type { RejectionReason } from '../features/conversation/index.ts';
import type { LanguageToggleStrings } from '../features/i18n/index.ts';
import type { PedagogyStrings } from '../features/pedagogy/index.ts';
import type { ServerViewStrings } from '../features/server-view/index.ts';
import type { KeyTheftStrings } from '../features/key-theft/index.ts';
import type { VerificationStrings } from '../features/verification/index.ts';

/** No-break space: French punctuation never starts a line on its own. */
const NBSP = ' ';

/**
 * A piece of a paragraph of the "Data and privacy" page: plain text, or a
 * link to another site (opened in a new tab, without referrer).
 */
export type TextRun = string | { readonly text: string; readonly href: string };

/** Paragraphs of the "Data and privacy" page, each a list of runs. */
export type Paragraphs = readonly (readonly TextRun[])[];

/** Privacy policy of the hosting platform, linked from the "Data and privacy" page. */
const HOST_PRIVACY_POLICY_URL = 'https://www.cloudflare.com/privacypolicy/';

/** Complaint page of the French data protection authority (CNIL). */
const CNIL_COMPLAINT_URL = 'https://www.cnil.fr/fr/plaintes';

/** Texts of the "Data and privacy" page, in one language. */
export interface PrivacyStrings {
  /** Text of every link to the page. */
  readonly link: string;
  /** Page title. */
  readonly title: string;
  /** One sentence under the title. */
  readonly lede: string;
  /** Links back to the demo. */
  readonly back: string;
  /** Said after the name of a link that opens in a new tab. */
  readonly opensNewTab: string;
  /** Who is responsible for the data. */
  readonly controller: PrivacySection;
  /** What the relay receives and keeps: an introduction, a list, then paragraphs. */
  readonly relay: PrivacySection & { readonly intro: string; readonly items: readonly string[] };
  /** What stays in the browser. */
  readonly browser: PrivacySection;
  /** The hosting platform. */
  readonly host: PrivacySection;
  /** What the demo does not have: accounts, cookies, audience measurement, trackers. */
  readonly absent: PrivacySection;
  /** Purpose and legal basis. */
  readonly purpose: PrivacySection;
  /**
   * Rights of the visitor. `contactIntro` and the contact line appear only
   * when the build sets a contact address; `after` follows in every case.
   */
  readonly rights: PrivacySection & {
    readonly contactIntro: string;
    /** Label of the contact line, before the address. */
    readonly contactLabel: string;
    readonly after: Paragraphs;
  };
}

/** One titled section of the "Data and privacy" page. */
export interface PrivacySection {
  readonly title: string;
  readonly paragraphs: Paragraphs;
}

/**
 * Texts of the "Data and privacy" page: who runs the demo, what the relay
 * and the browser keep and for how long, the host, the rights of the
 * visitor. Each statement rests on the code; `PrivacyPage.tsx` says where.
 */
const PRIVACY: PrivacyStrings = {
  link: 'Données et confidentialité',
  title: 'Données et confidentialité',
  lede: 'Ce que la démo enregistre, où, combien de temps, et pourquoi.',
  back: 'Retour à la démo',
  opensNewTab: '(s’ouvre dans un nouvel onglet)',
  controller: {
    title: 'Qui est responsable',
    paragraphs: [
      [
        'Enzo Monnier, auteur de cette démonstration pédagogique. C’est un projet personnel, sans but commercial.',
      ],
    ],
  },
  relay: {
    title: 'Ce que le relais reçoit et garde',
    intro: `Le relais est le serveur qui fait passer les messages entre les onglets d’une salle. Pour chaque participant, il enregistre${NBSP}:`,
    items: [
      `le pseudo choisi à l’entrée de la salle et l’heure de l’inscription${NBSP};`,
      `son rôle, participant ou intrus, et, pour l’intrus, le participant qu’il imite${NBSP};`,
      `ses clés publiques${NBSP}: clé d’identité, pré-clé signée et sa signature, clés à usage unique${NBSP};`,
      'les enveloppes chiffrées qui attendent leur destinataire, avec le pseudo de l’expéditeur, celui du destinataire et l’heure d’arrivée.',
    ],
    paragraphs: [
      [
        `Il ne reçoit jamais le texte des messages${NBSP}: chaque message est chiffré dans votre onglet avant d’être envoyé, et le relais ne détient aucune clé privée.`,
      ],
      [
        `Une clé à usage unique est supprimée dès qu’elle est remise à un correspondant. Une enveloppe est supprimée dès que son destinataire en accuse réception${NBSP}; le relais ne garde alors rien d’elle, pas même son identifiant.`,
      ],
      [
        `Tout le reste, pseudos et clés publiques compris, est effacé avec la salle environ 24${NBSP}h après le dernier échange d’un participant avec le relais. Une salle expirée n’est plus jamais servie. Si un quota gratuit de l’hébergeur empêche l’effacement, il est retenté, mais il peut alors attendre la prochaine visite de la salle.`,
      ],
      [
        'Les autres participants de la salle reçoivent, dans la vue serveur, votre pseudo, vos clés publiques, votre heure d’inscription, votre présence en ligne et, pour chaque message chiffré en attente, son expéditeur, son destinataire, son heure et le début du texte chiffré. Si l’un d’eux prend le rôle d’intrus, le relais, dans un mode malveillant annoncé à tous, lui remet les messages chiffrés destinés à sa cible. Choisissez un pseudo qui ne vous identifie pas.',
      ],
    ],
  },
  browser: {
    title: 'Ce qui reste dans votre navigateur',
    paragraphs: [
      [
        'Vos clés privées, l’état de vos sessions et l’historique de vos messages en clair sont enregistrés dans le stockage local du site (IndexedDB). Ils ne sont jamais envoyés et y restent sans limite de durée, jusqu’à ce que vous les effaciez.',
      ],
      [
        'L’onglet retient aussi, jusqu’à sa fermeture (sessionStorage), la salle et le pseudo qu’il joue, l’état du mode pédagogique et, pour l’intrus, sa cible. La langue choisie est gardée dans localStorage.',
      ],
      [
        `«${NBSP}Quitter la salle${NBSP}» efface de ce navigateur les clés, les sessions et l’historique de ce pseudo dans cette salle. Pour tout effacer, supprimez les données de ce site dans les réglages de votre navigateur.`,
      ],
    ],
  },
  host: {
    title: 'L’hébergeur',
    paragraphs: [
      [
        'Le site et le relais sont hébergés par Cloudflare. À ce titre, Cloudflare traite votre adresse IP et les données techniques de la connexion.',
      ],
      [
        `Le relais lui-même n’enregistre pas votre adresse IP. Les lignes que le code du relais écrit dans ses journaux ne contiennent que des noms d’événements, des codes d’erreur et des comptes${NBSP}: ni pseudo, ni clé, ni identifiant de salle. Le journal automatique de chaque requête est désactivé.`,
      ],
      [
        `Cloudflare est une société américaine${NBSP}: ces données peuvent être traitées hors de l’Union européenne, notamment aux États-Unis. Sa `,
        { text: 'politique de confidentialité', href: HOST_PRIVACY_POLICY_URL },
        ' décrit les garanties qu’elle applique à ces transferts, et ce qu’elle conserve, où et combien de temps.',
      ],
    ],
  },
  absent: {
    title: 'Ce qui n’existe pas',
    paragraphs: [
      [
        'Pas de compte, pas de cookie déposé par le site, pas de mesure d’audience, pas de traceur. Les polices sont servies par le site lui-même, et sa politique de sécurité des contenus (CSP) interdit au navigateur de charger quoi que ce soit depuis un autre domaine.',
      ],
    ],
  },
  purpose: {
    title: 'Pourquoi ces données',
    paragraphs: [
      [
        `Elles servent uniquement à faire fonctionner la démonstration${NBSP}: publier les clés publiques et faire passer les messages chiffrés entre les participants d’une salle. Base légale${NBSP}: l’intérêt légitime de l’auteur à montrer le fonctionnement du chiffrement de bout en bout.`,
      ],
    ],
  },
  rights: {
    title: 'Vos droits',
    paragraphs: [
      [
        'Vous pouvez demander l’accès à vos données, leur rectification, leur effacement ou la limitation de leur traitement, et vous opposer à leur traitement.',
      ],
    ],
    contactIntro: 'Pour exercer ces droits, écrivez à l’auteur.',
    contactLabel: `Contact${NBSP}:`,
    after: [
      [
        `En pratique, les données du relais s’effacent d’elles-mêmes environ 24${NBSP}h après le dernier échange d’un participant avec le relais, et celles de votre navigateur s’effacent depuis ses réglages.`,
      ],
      [
        'Vous pouvez aussi adresser une réclamation à la ',
        { text: 'CNIL', href: CNIL_COMPLAINT_URL },
        ', l’autorité française de protection des données.',
      ],
    ],
  },
};

/** Texts of the language selector. */
const LANGUAGE: LanguageToggleStrings = {
  legend: 'Langue de l’interface',
  codes: { fr: 'FR', en: 'EN' },
  names: { fr: 'Français', en: 'English' },
};

/**
 * Why a received envelope was refused, one sentence per engine code. Typed
 * as a complete record: a new rejection code fails to compile until it is
 * explained here.
 */
const REJECTIONS: Readonly<Record<RejectionReason, string>> = {
  INVALID_PAYLOAD: 'l’enveloppe ne respecte pas le format attendu.',
  NO_SESSION: 'aucune session n’existe avec cet expéditeur.',
  SESSION_SUPERSEDED:
    'il appartient à une session abandonnée après une ouverture simultanée des deux côtés.',
  INVALID_PLAINTEXT: 'le message déchiffré ne respecte pas le format attendu.',
  INVALID_INPUT: 'l’en-tête d’ouverture de session est invalide.',
  INVALID_PREKEY_SIGNATURE: 'la signature de la pré-clé ne correspond pas.',
  INVALID_PUBLIC_KEY: 'une clé publique de l’en-tête est inutilisable.',
  UNKNOWN_SIGNED_PREKEY: 'il vise une pré-clé signée inconnue de cet onglet.',
  UNKNOWN_ONE_TIME_PREKEY: 'il vise une clé à usage unique déjà consommée ou inconnue.',
  AUTHENTICATION_FAILED: 'authentification invalide, le message a été altéré.',
  DUPLICATE_MESSAGE: `il avait déjà été reçu une fois${NBSP}: ce second exemplaire n’est pas déchiffré.`,
  INVALID_HEADER: 'l’en-tête du message est invalide.',
  TOO_MANY_SKIPPED_MESSAGES: 'trop de messages manquent avant celui-ci.',
  SENDING_CHAIN_NOT_READY: 'la chaîne de clés n’était pas prête.',
  CHAIN_EXHAUSTED: 'la chaîne de clés est épuisée.',
  INVALID_RATCHET_KEY: 'la clé Diffie-Hellman de l’en-tête est inutilisable.',
  INVALID_STATE: 'l’état de la session est incohérent.',
};

/**
 * « tour de Bob », « tour d’Alice ».
 *
 * @param who - Pseudo.
 * @returns The phrase.
 */
function turnOf(who: string): string {
  return `tour ${of(who)}`;
}

/**
 * « de Bob », « d’Alice » : the preposition de, elided before a vowel or a mute h.
 *
 * @param who - Pseudo.
 * @returns The phrase.
 */
function of(who: string): string {
  return /^[aeiouyhàâäéèêëîïôöùûü]/i.test(who) ? `d’${who}` : `de ${who}`;
}

/** Texts of the teaching mode. */
const PEDAGOGY: PedagogyStrings = {
  toggle: 'Pédagogie',
  locations: {
    secret: 'Secret · reste dans l’onglet',
    relay: 'Envoyé au relais',
    held: 'Retenu · pas encore envoyé au relais',
    pending: 'En attente · pas encore envoyé au relais',
  },
  erased: 'Secret effacé au rechargement',
  showFull: 'Afficher toute la valeur',
  copy: (label) => `Copier la valeur «${NBSP}${label}${NBSP}»`,
  copied: 'Valeur copiée.',
  describe: (label, bytes, start) => `${label}, ${bytes}${NBSP}octets, commence par ${start}`,
  message: {
    summaryEncrypted: 'Comment ce message a été chiffré',
    summaryDecrypted: 'Comment ce message a été déchiffré',
    summaryRejected: 'Pourquoi ce message a été rejeté',
    chainKey: (chain, messageNumber) =>
      chain === 'sending'
        ? `Clé de chaîne d’envoi n°${messageNumber}`
        : `Clé de chaîne de réception n°${messageNumber}`,
    skippedKey: (messageNumber) => `Clé de message n°${messageNumber} mise de côté`,
    header: 'En-tête',
    ciphertext: (bytes) => `Texte chiffré · XChaCha20-Poly1305 · ${bytes}${NBSP}octets`,
    headerFields: {
      dh: 'clé publique de cliquet de l’expéditeur',
      pn: 'longueur de sa chaîne d’envoi précédente',
      n: 'numéro du message dans sa chaîne',
    },
    explain: {
      encryptFirst: (peer) =>
        `Premier message de la session${NBSP}: la chaîne d’envoi vient du secret X3DH. La clé de chaîne n°0 a produit la clé de ce seul message, puis elle a avancé d’un cran${NBSP}: l’état de la session ne garde que la nouvelle. L’en-tête porte aussi les clés publiques dont ${peer} a besoin pour retrouver le secret.`,
      encryptNewChain: (peer) =>
        `${peer} a écrit avec une nouvelle clé de cliquet${NBSP}: cet onglet a alors tiré une nouvelle paire Diffie-Hellman, donc une chaîne d’envoi neuve. La clé de chaîne n°0 a produit la clé de ce seul message, puis elle a avancé d’un cran${NBSP}: l’état de la session ne garde que la nouvelle.`,
      encrypt: (messageNumber) =>
        `La clé de chaîne n°${messageNumber} a produit la clé de ce seul message, puis elle a avancé d’un cran${NBSP}: l’état de la session ne garde que la nouvelle. Le texte est chiffré avec XChaCha20-Poly1305, qui authentifie aussi l’en-tête.`,
      decryptFirst: (peer) =>
        `Premier message ${of(peer)}${NBSP}: cet onglet a d’abord retrouvé le secret X3DH, puis la chaîne de réception a donné la clé de ce message. L’en-tête et le texte chiffré ont été authentifiés avant l’affichage.`,
      decryptRatchet: (peer, messageNumber) =>
        `${peer} a changé de paire Diffie-Hellman${NBSP}: cet onglet a fait avancer sa clé racine, ouvert une nouvelle chaîne de réception et tiré à son tour une paire neuve pour sa prochaine réponse. La clé de chaîne n°${messageNumber} a donné la clé de ce message.`,
      decryptSkipped: (messageNumber) =>
        `Ce message est arrivé après un message plus récent${NBSP}: sa clé (n°${messageNumber}) avait été mise de côté à ce moment-là. Elle a servi une fois, puis l’état de la session l’a retirée.`,
      decrypt: (messageNumber) =>
        `La clé de chaîne de réception n°${messageNumber} a donné la clé de ce message${NBSP}; l’en-tête et le texte chiffré ont été authentifiés. L’état de la session ne garde pas cette clé.`,
      skippedStored: (count) =>
        `Des messages précédents ne sont pas encore arrivés${NBSP}: ${count}${NBSP}clé(s) de message ont été mises de côté pour les déchiffrer à leur arrivée.`,
      rejected: (reason) =>
        `Ce message a été rejeté${NBSP}: ${reason} Aucun texte n’a été produit et l’état de la session n’a pas changé.`,
      noTrace: 'Aucune trace de chiffrement n’est disponible pour ce message.',
      erased: `La page a été rechargée depuis${NBSP}: les secrets de ce message (clés) ont été effacés de cet onglet. Seule sa partie publique, celle que le relais a vue, a été gardée.`,
    },
  },
  session: {
    pill: (peer, time) => `Session ouverte avec ${peer} · X3DH · ${time}`,
    summary: 'Comment la session a été ouverte',
    explainInitiator: (peer, exchanges) =>
      `${peer} était peut-être hors ligne${NBSP}: cet onglet a pris son lot de clés publiques sur le relais, vérifié la signature de sa pré-clé, puis combiné ${exchanges}${NBSP}échanges Diffie-Hellman. Le secret obtenu ne circule jamais${NBSP}: ${peer} le recalcule de son côté.`,
    explainRecipient: (peer, exchanges) =>
      `${peer} a ouvert la session avec son premier message, dont l’en-tête portait ses clés publiques. Cet onglet a refait les ${exchanges}${NBSP}échanges Diffie-Hellman avec ses propres clés privées et retrouvé le même secret, qui n’a jamais circulé.`,
    signature: (recipient) =>
      `Signature de la pré-clé ${of(recipient)} vérifiée avec sa clé d’identité.`,
    exchanges: {
      dh1: (a, b) => `identité ${a} × pré-clé signée ${b}`,
      dh2: (a, b) => `éphémère ${a} × identité ${b}`,
      dh3: (a, b) => `éphémère ${a} × pré-clé signée ${b}`,
      dh4: (a, b) => `éphémère ${a} × clé à usage unique ${b}`,
    },
    memoryCopy: `Pour vous les montrer, la démo garde dans la mémoire de cet onglet une copie des secrets de cette session et de ses messages${NBSP}; un rechargement de la page l’efface. L’état de la session, lui, ne garde que les clés dont il a encore besoin.`,
    sharedKey: 'Secret partagé SK',
    sharedKeyFormula: 'HKDF(DH1 ‖ DH2 ‖ DH3 [‖ DH4])',
  },
  turn: {
    title: (who) => `Nouvelles clés Diffie-Hellman${NBSP}: ${turnOf(who)}`,
    explain: `Une nouvelle paire de clés a été tirée et mélangée à la clé racine${NBSP}: les clés des messages suivants ne se calculent pas à partir des précédentes.`,
  },
  capricious: {
    title: 'Réseau capricieux',
    explain: `Retenez vos envois chiffrés dans cet onglet, puis relâchez-les dans l’ordre de votre choix ou perdez-en un${NBSP}: le correspondant remet les messages dans l’ordre grâce au numéro de l’en-tête.`,
    toggle: 'Retenir mes envois',
    empty: `Aucun envoi retenu. Écrivez des messages${NBSP}: ils attendront ici.`,
    held: (position, peer) => `Retenu n°${position} · pour ${peer}`,
    release: 'Relâcher',
    drop: 'Perdre',
    releaseLabel: (text) => `Relâcher «${NBSP}${text}${NBSP}»`,
    dropLabel: (text) => `Perdre «${NBSP}${text}${NBSP}»`,
  },
};

/** Texts of the server view panel. */
const SERVER_VIEW: ServerViewStrings = {
  title: 'Vue serveur',
  subtitle: 'Lu dans les tables du relais, en abrégé. Aucun message en clair.',
  room: (shortId) => `salle ${shortId}`,
  collapse: 'Replier la vue serveur',
  expand: 'Déplier la vue serveur',
  sections: {
    participants: 'Participants et clés publiques',
    envelopes: (total) => `Enveloppes en attente (${total})`,
    journal: 'Trames relayées',
  },
  participant: {
    identity: 'identité',
    signedPrekey: (id) => `pré-clé signée n°${id}`,
    oneTimeStock: (count) => `${count}${NBSP}clés à usage unique en réserve`,
    intruder: 'intrus',
  },
  envelope: {
    size: (bytes) => `${bytes}${NBSP}o`,
    previewCut: (characters) => `aperçu${NBSP}: ${characters}${NBSP}premiers caractères`,
    truncated: (shown, total) => `Les ${shown} plus récentes sur ${total}.`,
  },
  empty: {
    participants:
      'Le relais ne détient rien pour l’instant. Entrez dans la salle pour publier vos clés publiques.',
    envelopes: 'Aucune enveloppe en attente.',
    journal: 'Aucune trame relayée depuis l’ouverture du panneau.',
  },
  loading: 'Connexion au relais…',
  stale: 'Dernier état connu, en attente d’une vue à jour.',
  errors: {
    'relay-unreachable':
      'Relais injoignable. La vue reviendra quand la connexion au relais sera rétablie.',
    'relay-closed': `Connexion au relais fermée${NBSP}: la vue n’est plus mise à jour.`,
    'snapshot-timeout': 'Le relais n’a pas envoyé l’état de ses tables à temps.',
    quota: (resume) =>
      `Limite gratuite quotidienne du relais atteinte${NBSP}: la vue reviendra quand la démo reprendra, à ${resume}.`,
    retry: 'Réessayer',
  },
  malicious: (target) =>
    `Mode malveillant${NBSP}: le relais sert les clés de l’intrus à la place de celles ${of(target)} et lui détourne les enveloppes qui lui sont destinées.`,
  events: {
    participantRegistered: (pseudo, keys) =>
      `inscription ${pseudo} · identité, pré-clé signée, ${keys}${NBSP}clés à usage unique`,
    intruderRegistered: (pseudo) => `inscription ${pseudo} · rôle intrus`,
    prekeysAdded: (pseudo, count) => `${pseudo} · +${count}${NBSP}clés à usage unique`,
    bundleServed: (target, requester, prekeyId) =>
      prekeyId === null
        ? `lot ${of(target)} remis à ${requester} · réserve vide`
        : `lot ${of(target)} remis à ${requester} · clé n°${prekeyId} supprimée`,
    bundleSubstituted: (intruder) => `· remplacé par le lot ${of(intruder)}`,
    identityServed: (target, requester) => `clé d’identité ${of(target)} remise à ${requester}`,
    identitySubstituted: (intruder) => `· remplacée par celle ${of(intruder)}`,
    impersonationStarted: (intruder, target) =>
      `mode malveillant · ${intruder} se fait passer pour ${target}`,
    envelopeStored: (sender, recipient, bytes) =>
      `enveloppe ${sender} › ${recipient} ${bytes}${NBSP}o`,
    envelopeDelivered: (recipient, id) => `remise à ${recipient} ${id}`,
    envelopeRedirected: (addressedTo) => `· détournée, destinée à ${addressedTo}`,
    envelopeAcknowledged: (recipient, id) => `accusé ${recipient} ${id} · supprimée`,
    connectionOpened: (pseudo, firstTime) =>
      firstTime ? `${pseudo} connecté · inscription` : `${pseudo} connecté · reconnexion`,
    connectionClosed: (pseudo) => `${pseudo} déconnecté`,
    roomActivity: 'activité de la salle enregistrée',
    roomPurged: 'salle purgée · tables effacées',
  },
};

/** Texts of the identity verification. */
const VERIFICATION: VerificationStrings = {
  title: (peer) => `Numéro de sécurité avec ${peer}`,
  numberLabel: 'Numéro de sécurité, 12 groupes de 5 chiffres',
  status: {
    unverified: 'Non vérifié',
    verified: 'Vérifié',
    'key-changed': 'Clé changée',
    mismatch: 'Discordant',
  },
  open: (peer, status) =>
    `Numéro de sécurité avec ${peer}${NBSP}: ${status}. Ouvrir la comparaison`,
  menuItem: 'Numéro de sécurité',
  close: 'Fermer',
  instruction: (peer) =>
    `Comparez ce numéro avec celui affiché dans l’onglet ${of(peer)}, à voix haute ou côte à côte. S’ils sont identiques, personne ne s’est glissé entre vous.`,
  preview: (peer) =>
    `Aucun message n’a encore été échangé${NBSP}: ce numéro est calculé avec la clé que le relais annonce pour ${peer}. Il peut déjà être comparé.`,
  needsSession: `Le marquage «${NBSP}vérifié${NBSP}» se fait sur la clé d’une session ouverte${NBSP}: il sera possible après le premier message.`,
  lookingUp: (peer) => `Demande de la clé d’identité ${of(peer)} au relais…`,
  lookupFailed: `Le relais n’a pas répondu${NBSP}: le numéro ne peut pas encore être calculé.`,
  notRegistered: (peer) =>
    `${peer} n’est pas inscrit dans cette salle${NBSP}: il n’y a pas de numéro à comparer.`,
  waitingForKeys: 'Chargement de vos clés…',
  retry: 'Réessayer',
  verifiedText: (peer) =>
    `Vous avez comparé ce numéro avec celui ${of(peer)}. Si la clé d’identité ${of(peer)} change, ce statut repasse à «${NBSP}clé changée${NBSP}» et une alerte s’affiche.`,
  actions: {
    markVerified: `Identiques${NBSP}: marquer comme vérifié`,
    markNewVerified: `Identiques${NBSP}: marquer le nouveau numéro comme vérifié`,
    theyDiffer: 'Ils diffèrent',
    compareAgain: 'Comparer à nouveau',
    unverify: 'Retirer la vérification',
  },
  mismatch: {
    title: 'Les deux numéros diffèrent',
    text: (peer) =>
      `La clé reçue pour ${peer} n’est pas la sienne${NBSP}: un intermédiaire a pu la substituer. N’envoyez plus rien dans cette conversation.`,
    why: `Pourquoi${NBSP}?`,
    whyText:
      'Chaque onglet calcule le numéro à partir de sa propre clé d’identité et de celle qu’il a reçue pour l’autre. Si le relais a remis à l’un de vous la clé d’un tiers, les deux calculs ne portent plus sur les mêmes clés et les numéros diffèrent. Ce tiers peut lire ce que vous lui envoyez, mais il ne peut pas faire coïncider les numéros sans la clé privée de votre correspondant.',
  },
  keyChanged: {
    title: (peer) => `La clé d’identité ${of(peer)} a changé`,
    text: (peer) =>
      `Le numéro que vous aviez vérifié ne correspond plus${NBSP}: ${peer} utilise une autre clé d’identité depuis. La conversation n’est plus vérifiée.`,
    previous: 'Numéro vérifié auparavant',
    current: 'Nouveau numéro',
    steps: (peer) => [
      `Comparez le nouveau numéro avec celui affiché dans l’onglet ${of(peer)}.`,
      `S’ils sont identiques, ${peer} a seulement changé de clé (nouvel appareil, données effacées)${NBSP}: marquez le nouveau numéro comme vérifié.`,
      `S’ils diffèrent, quelqu’un s’est placé entre vous${NBSP}: n’envoyez plus rien.`,
    ],
    banner: (peer) =>
      `Le numéro de sécurité vérifié avec ${peer} ne correspond plus à sa clé. Comparez le nouveau numéro avant d’écrire.`,
    compare: 'Comparer le nouveau numéro',
  },
  notices: {
    'key-replaced': `La clé a changé pendant la comparaison${NBSP}: rien n’a été enregistré. Comparez le numéro affiché maintenant.`,
    'no-session': `Aucune session ouverte${NBSP}: il n’y a rien à marquer pour l’instant.`,
    failed: `L’enregistrement a échoué${NBSP}: rien n’a changé. Réessayez.`,
  },
};

/** Texts of the key-theft simulation. */
const KEY_THEFT: KeyTheftStrings = {
  steal: 'Simuler un vol de clé',
  stop: 'Terminer la simulation du vol',
  disabledReason: (peer) =>
    `Aucune session ouverte avec ${peer}${NBSP}: il n’y a pas encore d’état à copier. Envoyez ou recevez un premier message.`,
  disabledNoPeer: `Personne d’autre dans la salle${NBSP}: il n’y a pas d’état de session à copier.`,
  dialog: {
    title: `Simuler un vol de clé${NBSP}?`,
    body: (peer) => [
      `Cet onglet va copier l’état actuel de votre session avec ${peer}${NBSP}: clés de chaîne, clé privée de cliquet, clés de messages mises de côté. Le vol réel de l’appareil livrerait en plus vos clés d’identité et l’historique en clair enregistré dans ce navigateur.`,
      'L’attaquant tentera ensuite, avec cette copie, de déchiffrer chaque message de la conversation, passé et à venir. Chaque message affichera le résultat de cette tentative.',
      `Rien n’est envoyé ni enregistré${NBSP}: la copie reste dans la mémoire de cet onglet et votre vraie session n’est pas modifiée.`,
    ],
    cancel: 'Annuler',
    confirm: 'Copier l’état et simuler',
  },
  banner: {
    title: (time) => `Vol de clé simulé à ${time}`,
    holds: (peer, time) =>
      `L’attaquant détient une copie de l’état de votre session avec ${peer}, prise à ${time}${NBSP}: clés de chaîne, clé privée de cliquet, clés de messages mises de côté. Chaque message indique ce qu’il lit avec cette copie, après une vraie tentative de déchiffrement.`,
    otherPeer: (peer) => `Les marques s’affichent dans la conversation avec ${peer}.`,
    countsCaption: 'Messages par résultat, avant et après le vol',
    before: 'Avant le vol',
    after: 'Après le vol',
    readable: 'Lisibles',
    unreadable: 'Illisibles',
    notEvaluated: 'Non évalués',
  },
  separator: (time) => `Vol de clé simulé · ${time}`,
  tags: {
    readable: 'Lisible par l’attaquant',
    unreadable: (short) => `Illisible${NBSP}: ${short}`,
    notEvaluated: 'Non évalué',
  },
  recovered: 'Texte retrouvé par l’attaquant',
  quote: (text) => `«${NBSP}${text}${NBSP}»`,
  unreadable: {
    MESSAGE_KEY_ERASED: {
      short: 'antérieur au vol',
      sentence: 'Sa clé avait déjà servi et avait été effacée avant le vol.',
    },
    CHAIN_CLOSED_BEFORE_THEFT: {
      short: 'antérieur au vol',
      sentence: 'Toute sa chaîne de clés avait été close et effacée avant le vol.',
    },
    RATCHET_KEY_AFTER_THEFT: {
      short: 'clés renouvelées',
      sentence: `Il est protégé par une clé de cliquet créée après le vol${NBSP}: la copie ne la contient pas.`,
    },
    AUTHENTICATION_FAILED: {
      short: 'enveloppe altérée',
      sentence: `Le déchiffrement a échoué à l’authentification${NBSP}: enveloppe altérée ou forgée.`,
    },
    TOO_MANY_SKIPPED_MESSAGES: {
      short: 'trop loin dans sa chaîne',
      sentence: `Il est trop loin dans sa chaîne${NBSP}: il faudrait dériver trop de clés intermédiaires.`,
    },
    INVALID_HEADER: {
      short: 'en-tête invalide',
      sentence: `Son en-tête est invalide${NBSP}: il n’y a rien à tenter.`,
    },
  },
  notEvaluated: {
    NO_PAYLOAD: `Enveloppe rejetée par cet onglet, dont aucun octet n’est gardé${NBSP}: rien à tenter.`,
    INVALID_PAYLOAD: `Les octets gardés ne suivent pas le format des enveloppes${NBSP}: rien à tenter.`,
    INVALID_PLAINTEXT: `Le déchiffrement a réussi, mais le contenu n’est pas un message${NBSP}: pas de texte à montrer.`,
  },
  recovery: {
    victimTitle: 'Vous émettez sous une nouvelle clé de cliquet',
    victimText: (peer) =>
      `L’attaquant ne lit plus vos messages à partir d’ici. Ceux que ${peer} écrit avant d’avoir reçu ce message restent lisibles.`,
    peerTitle: (peer) => `${peer} a reçu votre nouvelle clé`,
    peerText: (peer) =>
      `${peer} répond sous sa propre nouvelle clé de cliquet${NBSP}: à partir d’ici, l’attaquant ne lit plus rien, dans aucun sens.`,
  },
  trace: {
    summary: 'Comment l’attaquant a tenté de lire ce message',
    explainRead: `Une clé de la copie volée mène à la clé de ce message${NBSP}: le déchiffrement a réussi.`,
    explainFailed: (reason) => `Tentative échouée. ${reason}`,
    header: 'En-tête observé sur le relais',
    heldKey: (number) => `Clé du message n°${number}, déjà retrouvée`,
    victimCopy: (decrypted) =>
      decrypted
        ? 'Message déchiffré avec la copie de votre état.'
        : 'La copie de votre état ne déchiffre pas ce message.',
    sendingChain: (same, first, number) =>
      same
        ? first === null
          ? `Le message n°${number} appartient à la chaîne d’envoi volée.`
          : `Le message n°${number} appartient à la chaîne d’envoi volée, qui donne encore les clés à partir du n°${first}.`
        : `Le message n°${number} n’appartient pas à la chaîne d’envoi volée.`,
    stolenRatchetKey: 'Clé de cliquet de la chaîne volée',
    headerRatchetKey: 'Clé de cliquet de l’en-tête',
    messageKey: (number) => `Clé du message n°${number}, dérivée par l’attaquant`,
    ciphertext: (bytes) => `Texte chiffré · ${bytes}${NBSP}octets`,
  },
};

/** The French dictionary. */
export const STRINGS_FR = {
  /** Identity of the app. */
  app: {
    /** Project name, shown as the brand link of every screen. */
    name: 'Huis clos',
    /** Accessible name of the brand link. */
    homeLink: 'Huis clos, retour à l’accueil',
  },

  /** Titles of the browser tab, per screen. */
  documentTitle: {
    home: 'Huis clos',
    room: 'Salle · Huis clos',
    chatControl: 'Chat Control et le chiffrement de bout en bout · Huis clos',
    privacy: 'Données et confidentialité · Huis clos',
    invalidRoom: 'Lien de salle invalide · Huis clos',
    error: 'Page introuvable · Huis clos',
  },

  /** Educational warning, shown on every screen. */
  disclaimer: {
    /** One-line version of the warning strip. */
    text: `Projet pédagogique, non audité${NBSP}: ne l’utilisez pas pour des échanges sensibles.`,
    /** Version of the strip under 640 px. */
    short: 'Projet pédagogique, non audité.',
    /** Title of the long version (home card). */
    title: 'Projet pédagogique, non audité',
    /** Body of the long version (home card). */
    details:
      'Le protocole suit le modèle de Signal (X3DH et Double Ratchet) avec des primitives reconnues, mais personne n’en a fait l’audit. Ne l’utilisez pas pour des échanges sensibles.',
  },

  /** Language selector. */
  language: LANGUAGE,

  /** Chat Control page and the links that lead to it. */
  /**
   * Chat Control page. The title is provisional (to be chosen by the project
   * owner): it is defined here only, the link and the tab title follow it.
   */
  chatControl: {
    /** Text of every link to the page. */
    link: 'Chat Control et le chiffrement de bout en bout',
    /** Page title. */
    title: 'Chat Control et le chiffrement de bout en bout',
  },

  /** "Data and privacy" page. */
  privacy: PRIVACY,

  /** Home page. */
  home: {
    title: 'Une messagerie chiffrée de bout en bout, faite pour être lue.',
    lede: `Ouvrez une salle dans deux onglets, écrivez entre Alice et Bob, et regardez ce que le serveur voit passer${NBSP}: des clés publiques et du bruit.`,
    /** Main action. */
    create: 'Créer une salle',
    /** How to play, under the main action. */
    howTo: `Créez une salle, puis ouvrez son lien dans un second onglet${NBSP}: un onglet joue Alice, l’autre Bob.`,
    showcase: {
      title: 'Ce que montre la démo',
      perMessageKey: {
        title: 'Une clé par message',
        text: 'Le mode pédagogique affiche la clé de chaîne, l’en-tête et le texte chiffré de chaque message, avec une phrase pour le lire.',
      },
      serverView: {
        title: 'Ce que voit le serveur',
        text: 'La vue serveur montre, lus dans les tables du relais, les pseudos, les clés publiques et les enveloppes chiffrées qu’il garde et relaie. Aucun message en clair n’y passe.',
      },
      verify: {
        title: 'Vérifier, puis attaquer',
        text: 'Comparez vos numéros de sécurité, laissez un intrus s’interposer, simulez un vol de clé.',
      },
    },
    footer: {
      license: 'Code source sous licence MIT',
      privacy: 'Aucun traceur, aucun compte',
    },
  },

  /** Room entry: room link and pseudo choice. */
  join: {
    /** Step title for the visitor who just created the room. */
    createdStep: 'Salle créée',
    /** Step title for the visitor who opened a link. */
    linkStep: 'Lien de la salle',
    linkLabel: 'Lien de la salle',
    linkHelp: `Ouvrez ce lien dans un second onglet pour jouer l’autre personne. La salle s’efface après 24${NBSP}h sans activité.`,
    copy: 'Copier le lien',
    copied: 'Lien copié.',
    copyFailed: `Copie impossible${NBSP}: sélectionnez le lien et copiez-le.`,
    pseudoStep: `Qui êtes-vous dans cet onglet${NBSP}?`,
    alice: { title: 'Alice', description: 'Ouvre la conversation' },
    bob: { title: 'Bob', description: 'Peut être hors ligne au début' },
    other: { title: 'Autre pseudo', description: 'À choisir librement' },
    customLabel: 'Votre pseudo',
    customHint: `1 à 24 caractères${NBSP}: lettres sans accent, chiffres, tiret ou tiret bas.`,
    errors: {
      empty: 'Indiquez un pseudo.',
      tooLong: (max: string) => `Ce pseudo est trop long${NBSP}: ${max}${NBSP}caractères au plus.`,
      invalid: `Ce pseudo contient un caractère refusé${NBSP}: utilisez des lettres sans accent, des chiffres, un tiret ou un tiret bas.`,
      taken: (pseudo: string) =>
        `«${NBSP}${pseudo}${NBSP}» est déjà utilisé dans cette salle, par une autre personne ou dans un autre onglet de ce navigateur. Choisissez un autre pseudo.`,
      reserved: (pseudo: string) =>
        `«${NBSP}${pseudo}${NBSP}» est réservé à l’intrus. Choisissez un autre pseudo, ou prenez le rôle d’intrus dans la section avancée.`,
    },
    intruder: {
      section: `Rôle avancé${NBSP}: l’intrus`,
      title: 'Intrus',
      description: 'Se place entre deux participants, avec la complicité annoncée du relais',
      pseudo: 'Intrus',
      targetLegend: `Quel participant l’intrus imite-t-il${NBSP}?`,
      otherTarget: 'Autre participant',
      targetLabel: 'Pseudo de la cible',
      targetHint: 'Un participant déjà entré dans la salle.',
      selfTarget: `L’intrus ne peut pas se viser lui-même${NBSP}: choisissez un participant déjà entré dans la salle.`,
      theTarget: 'la cible',
      consequencesTitle: 'Ce que cela déclenche',
      consequences: (target: string) => [
        `Le relais passe en mode malveillant, annoncé à tous les participants.`,
        `Il remet les clés publiques de l’intrus à quiconque demande celles ${of(target)}.`,
        `${target} ne reçoit plus rien${NBSP}: les messages qui lui sont destinés arrivent dans cet onglet.`,
        'La salle reste dans cet état jusqu’à sa purge.',
      ],
      refusals: {
        INVALID_INTRUDER_TARGET: (_pseudo: string, target: string) =>
          `«${NBSP}${target}${NBSP}» n’est pas inscrit dans cette salle${NBSP}: la cible doit y être entrée avant l’intrus. Choisissez un participant présent.`,
        INTRUDER_ALREADY_PRESENT: () =>
          `Cette salle a déjà son intrus${NBSP}: il ne peut y en avoir qu’un. Entrez comme participant.`,
        ROLE_MISMATCH: (pseudo: string) =>
          `«${NBSP}${pseudo}${NBSP}» est déjà inscrit dans cette salle avec un autre rôle ou une autre cible, et le relais ne change jamais un rôle. Reprenez la cible d’origine, ou entrez comme participant.`,
      },
    },
    enter: (pseudo: string) => `Entrer comme ${pseudo}`,
    enterGeneric: 'Entrer dans la salle',
    keysHelp:
      'Vos clés sont générées dans cet onglet. Seules les clés publiques partent vers le relais.',
    progress: {
      starting: 'Génération de vos clés dans cet onglet…',
      connecting: 'Publication de vos clés publiques sur le relais…',
      waiting: 'En attente du relais…',
    },
  },

  /** Teaching mode. */
  pedagogy: PEDAGOGY,

  /** Server view panel. */
  serverView: SERVER_VIEW,

  /** Identity verification. */
  verification: VERIFICATION,

  keyTheft: KEY_THEFT,

  /** Conversation screen. */
  room: {
    /** Followed by the pseudo of the tab: "Vous êtes Alice". */
    youAre: 'Vous êtes',
    tabs: {
      label: 'Affichage',
      conversation: 'Conversation',
      server: 'Vue serveur',
    },
    // Visually hidden page headings of the conversation screen.
    heading: (peer: string) => `Conversation avec ${peer}`,
    headingAlone: 'Salle de conversation',
    peerPicker: {
      label: 'Correspondant',
      online: (peer: string) => `${peer}, en ligne`,
      offline: (peer: string) => `${peer}, hors ligne`,
      unknown: (peer: string) => `${peer}, présence inconnue`,
    },
    intruder: {
      bandTitle: 'Vous êtes l’intrus',
      bandText: (target: string) =>
        `Le relais malveillant vous remet les clés et les messages destinés à ${target}. Vous les lisez avec vos propres clés, mais vos numéros de sécurité ne coïncideront avec ceux de personne.`,
      unknownTarget: 'votre cible',
      presentTitle: (pseudo: string) => `Un intrus est dans la salle${NBSP}: ${pseudo}`,
      presentText: `C’est la démonstration annoncée, pas une attaque cachée${NBSP}: le relais, en mode malveillant, remet les clés de l’intrus à la place de celles d’un participant et lui détourne ses messages. Comparez vos numéros de sécurité pour le voir.`,
      compare: 'Comparer les numéros',
      hide: 'Masquer',
    },
    newMessage: {
      title: (peer: string) => `Nouveau message de ${peer}`,
      show: 'Afficher la conversation',
    },
    closed: {
      title: 'Salle fermée dans cet onglet',
      text: 'Cet onglet n’est plus relié à la salle. Vos clés et votre historique, s’ils n’ont pas été effacés, restent dans ce navigateur.',
    },
    crash: {
      title: 'Cet écran a rencontré une erreur',
      text: 'Une donnée de la salle n’a pas pu être affichée. Revenez à l’accueil, ou, si l’erreur revient à chaque chargement, quittez la salle en effaçant les données de cet onglet.',
      leave: 'Quitter la salle et effacer mes données',
      failed: `L’effacement a échoué${NBSP}: rien n’a été supprimé. Réessayez.`,
    },
    presence: {
      online: (peer: string) => `${peer} en ligne`,
      offline: (peer: string) => `${peer} hors ligne`,
      unknown: (peer: string) => `${peer}${NBSP}: présence inconnue`,
      alone: 'Seul dans la salle',
    },
    menu: {
      label: 'Plus d’options',
      leave: 'Quitter la salle',
    },
    leaveDialog: {
      title: `Quitter la salle${NBSP}?`,
      body: 'Vos clés privées, vos sessions et l’historique de cette salle seront effacés de ce navigateur. Cette action est définitive.',
      relayNote: 'Le relais garde vos clés publiques jusqu’à l’expiration de la salle.',
      cancel: 'Annuler',
      confirm: 'Quitter et effacer',
      failed: `L’effacement a échoué${NBSP}: rien n’a été supprimé. Réessayez.`,
    },
    connection: {
      starting: 'Ouverture de vos clés dans cet onglet…',
      connecting: 'Connexion au relais…',
      reconnectingTitle: 'Connexion au relais perdue',
      causes: {
        'connect-failed': 'Le relais ne répond pas.',
        'handshake-failed': 'La connexion au relais n’a pas abouti.',
        'connection-lost': 'La connexion au relais a été coupée.',
      },
      retryIn: (seconds: string, attempt: string) =>
        `Nouvel essai dans ${seconds}${NBSP}s (tentative ${attempt}).`,
      unreachable: 'Le relais est injoignable.',
      paused: 'Les essais automatiques sont arrêtés.',
      retry: 'Réessayer',
      retryNow: 'Réessayer maintenant',
      quota: {
        title: 'Limite gratuite quotidienne atteinte',
        text: (resume: string) =>
          `Le relais gratuit a épuisé son quota du jour${NBSP}: la démo reprend à ${resume}. Vos messages restent dans cet onglet.`,
        resumesAt: (time: string) => `${time}, heure locale (00:00 UTC)`,
        resumesUtc: '00:00 UTC',
      },
      keepNote: 'Vos messages restent dans cet onglet et partiront à la reconnexion.',
      /** Short sentences for the screen-reader status region. */
      announce: {
        starting: 'Ouverture de vos clés.',
        connecting: 'Connexion au relais.',
        online: 'Connecté au relais.',
        reconnecting: 'Connexion au relais perdue, nouvel essai automatique.',
        paused: 'Connexion au relais perdue, essais automatiques arrêtés.',
        quota: 'Limite gratuite quotidienne du relais atteinte.',
      },
    },
    backgroundError: {
      title: 'Une opération en arrière-plan a échoué',
      text: `Aucun message n’est perdu${NBSP}: l’enveloppe concernée sera relivrée. Si cela se répète, rechargez la page.`,
      dismiss: 'Masquer',
    },
    thread: {
      /** Accessible name of the message list. */
      label: 'Messages',
      you: 'Vous',
      emptyTitle: 'Aucun message',
      emptyText: 'Le premier sera chiffré avant de quitter cet onglet.',
      peerOffline: (peer: string) =>
        `${peer} est hors ligne${NBSP}: vos messages l’attendront sur le relais.`,
      waitingTitle: 'En attente du correspondant',
      waitingText:
        'Personne d’autre n’est encore entré dans cette salle. Ouvrez son lien dans un second onglet et choisissez un autre pseudo.',
    },
    message: {
      delivery: {
        pending: 'En attente du relais',
        held: 'Retenu avant l’envoi',
        sent: 'Envoyé',
        failed: 'Non envoyé',
      },
      failure: {
        dropped: 'l’enveloppe a été perdue en route.',
        'relay-refused': 'le relais a refusé l’enveloppe.',
        'session-superseded':
          'il a été chiffré dans une session abandonnée, le correspondant ne peut pas le lire.',
        unknown: 'la raison n’a pas été conservée.',
      },
      intercepted: (target: string) => `Intercepté, destiné à ${target}`,
      unknownTime: 'heure inconnue',
      rejectedTitle: 'Message rejeté.',
      rejectedBecause: (reason: string) => `Message rejeté${NBSP}: ${reason}`,
      failedBecause: (reason: string) => `Non envoyé${NBSP}: ${reason}`,
      rejection: REJECTIONS,
      sessionContinues: 'Aucun texte n’est affiché. La session continue.',
    },
    composer: {
      label: (peer: string) => `Message pour ${peer}`,
      placeholder: (peer: string) => `Écrire à ${peer}…`,
      labelNoPeer: 'Message',
      placeholderNoPeer: 'En attente d’un correspondant…',
      send: 'Envoyer',
      hint: 'Chiffré dans cet onglet avant l’envoi.',
      keys: 'Entrée envoie, Maj + Entrée passe à la ligne.',
      limit: (max: string) => `${max}${NBSP}octets au plus par message.`,
      counter: (used: string, max: string) => `${used} / ${max}${NBSP}octets`,
      tooLong: (used: string, max: string) =>
        `Message trop long${NBSP}: ${used}${NBSP}octets sur ${max}${NBSP}autorisés.`,
      noPeer: 'Vous pourrez écrire dès qu’une autre personne sera entrée dans la salle.',
      suspended: 'Envoi suspendu',
      suspendedHint: (resume: string) => `Le relais reprend à ${resume}${NBSP}; rien n’est perdu.`,
      errors: {
        RELAY_OFFLINE: `Relais injoignable${NBSP}: le premier message a besoin des clés publiques du correspondant. Réessayez une fois reconnecté.`,
        UNKNOWN_PEER: 'Ce correspondant n’est pas inscrit dans la salle.',
        BUNDLE_REQUEST_FAILED:
          'Le relais n’a pas remis les clés publiques du correspondant. Réessayez.',
        INVALID_BUNDLE:
          'Les clés publiques du correspondant ont été refusées (signature invalide). Aucun message n’est parti.',
        MESSAGE_TOO_LONG: 'Message trop long.',
        STORAGE_FAILED: 'Le stockage local a refusé l’enregistrement. Aucun message n’est parti.',
        INVALID_SENDING_TIME: `L’horloge de cet appareil donne une date impossible${NBSP}: corrigez-la, puis renvoyez. Aucun message n’est parti.`,
        generic: 'L’envoi a échoué. Aucun message n’est parti.',
      },
    },
  },

  /** Screens shown when the room cannot be used from this tab. */
  exit: {
    roomFull: {
      title: 'Salle pleine',
      text: 'Cette salle accueille déjà le nombre maximal de participants. Créez une nouvelle salle pour jouer la démo.',
    },
    roomExpired: {
      title: 'Salle expirée',
      text: `Le relais a effacé cette salle après 24${NBSP}h sans activité, avec les clés publiques et les enveloppes qu’il détenait. Créez une nouvelle salle pour recommencer.`,
    },
    sessionReplaced: {
      title: 'Session ouverte dans un autre onglet',
      text: (pseudo: string) =>
        `Le pseudo ${pseudo} est maintenant utilisé par un autre onglet de ce navigateur, ou après un rechargement. Le relais n’accepte qu’une connexion par pseudo${NBSP}: cet onglet s’est retiré.`,
    },
    failed: {
      title: 'Impossible d’ouvrir vos clés dans cet onglet',
      text: 'Le stockage local du navigateur (IndexedDB) a refusé l’accès. Vérifiez que le site peut enregistrer des données, puis réessayez.',
    },
    rejected: {
      title: 'Le relais a refusé cet onglet',
      text: (code: string) => `Le relais a refusé l’identité de cet onglet (code ${code}).`,
    },
    actions: {
      home: 'Retour à l’accueil',
      newRoom: 'Créer une nouvelle salle',
      resume: 'Reprendre dans cet onglet',
      retry: 'Réessayer',
    },
  },

  /** Addresses that lead nowhere. */
  errors: {
    invalidRoom: {
      title: 'Lien de salle invalide',
      text: 'Ce lien ne contient pas un identifiant de salle valide. Vérifiez qu’il a été copié en entier, ou créez une nouvelle salle.',
    },
    notFound: {
      title: 'Page introuvable',
      text: 'Cette adresse ne correspond à aucune page de la démo.',
    },
    home: 'Retour à l’accueil',
  },
};

/** Shape every interface dictionary must have. */
export type AppStrings = typeof STRINGS_FR;
