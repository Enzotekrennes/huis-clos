/**
 * French text of the Chat Control page.
 *
 * Exposes `CONTENT_FR`. Every fact comes from `docs/chat-control-faits.md`
 * (checked on 2026-11-11) and carries its sources by their number in that
 * sheet; positions are attributed and dated; what the sheet lists as
 * uncertain is said as such. To be read by the project owner before going
 * online (D14).
 */
import type { ChatControlContent } from './content.ts';

/** No-break space, before high punctuation and inside « », as in the app dictionary. */
const NBSP = ' ';

export const CONTENT_FR: ChatControlContent = {
  kicker: 'Comprendre le débat',
  lede: [
    `«${NBSP}Chat Control${NBSP}» est le surnom que leurs opposants donnent à deux textes européens sur la lutte contre les abus sexuels sur enfants en ligne`,
    { cite: [1, 2, 7] },
    `. Cette page explique où se trouve le message en clair dans une messagerie chiffrée de bout en bout comme cette démo, ce que demandait la proposition de 2022, pourquoi une analyse des messages se ferait alors sur l’appareil, et où en sont les textes.`,
  ],
  checked: 'Faits vérifiés le 11 novembre 2026 sur sources primaires.',
  evolving: `Les négociations évoluent${NBSP}: cette page décrit l’état connu à cette date et peut être dépassée.`,
  sections: [
    {
      id: 'clair',
      heading: 'Où se trouve le message en clair',
      blocks: [
        {
          kind: 'p',
          text: [
            `Dans une messagerie chiffrée de bout en bout, seuls l’expéditeur et les destinataires accèdent au contenu en clair${NBSP}; les serveurs du fournisseur ne relaient que des données chiffrées`,
            { cite: [20] },
            '.',
          ],
        },
        {
          kind: 'p',
          text: [
            `C’est ce que montre la démo${NBSP}: Alice et Bob lisent leurs messages dans leur onglet, tandis que la vue serveur n’affiche que des clés publiques et des enveloppes chiffrées, du bruit pour qui ne détient pas les clés.`,
          ],
        },
      ],
    },
    {
      id: 'proposition-2022',
      heading: 'Ce que demandait la proposition de 2022',
      blocks: [
        {
          kind: 'p',
          text: [
            'Le 11 mai 2022, la Commission européenne a proposé un règlement permanent, COM(2022) 209 (procédure 2022/0155(COD))',
            { cite: [7, 4] },
            `. Il prévoyait des injonctions de détection contraignantes, émises par une autorité judiciaire ou administrative indépendante. Elles visaient le matériel pédocriminel connu ou nouveau et la sollicitation d’enfants, sans exclure les services chiffrés de bout en bout${NBSP}; le choix des technologies était laissé au fournisseur`,
            { cite: [7] },
            '.',
          ],
        },
        {
          kind: 'p',
          text: [
            `Ses opposants surnomment ce texte permanent «${NBSP}Chat Control 2.0${NBSP}», et le régime provisoire «${NBSP}Chat Control 1.0${NBSP}»`,
            { cite: [1] },
            '.',
          ],
        },
      ],
    },
    {
      id: 'appareil',
      heading: 'Pourquoi une analyse se ferait sur l’appareil',
      blocks: [
        {
          kind: 'p',
          text: [
            `Puisque les serveurs ne relaient que des données chiffrées, une analyse des messages ne peut s’insérer que sur l’appareil, sauf à renoncer au chiffrement ou à le contourner`,
            { cite: [20, 21] },
            '.',
          ],
        },
        {
          kind: 'p',
          text: [
            `C’est l’analyse côté client${NBSP}: un programme examine le contenu en clair sur l’appareil, avant le chiffrement ou après la réception, en le comparant à des empreintes de contenus connus ou au moyen de classifieurs, puis le signale à un tiers ou affiche une alerte locale`,
            { cite: [22] },
            '. Le schéma situe cet endroit dans l’application de la démo.',
          ],
        },
        { kind: 'diagram' },
        { kind: 'h3', text: 'Ce que cela change' },
        {
          kind: 'p',
          text: [
            `Le chiffrement entre les deux appareils n’est pas modifié${NBSP}: le relais ne voit toujours que du bruit. Ce qui change, c’est qu’un programme lit le message en clair sur l’appareil, à côté d’Alice et de Bob, et peut en signaler quelque chose à un tiers`,
            { cite: [22] },
            `. Dans le modèle que montre la démo, ce clair n’existe que pour les deux personnes qui se parlent.`,
          ],
        },
        {
          kind: 'p',
          text: [
            `Dire que cette analyse «${NBSP}casse${NBSP}» le chiffrement est une qualification, et elle est contestée${NBSP}: des chercheurs estiment qu’elle sape les protections du chiffrement de bout en bout`,
            { cite: [23] },
            `, l’Internet Watch Foundation soutient que contrôler les contenus connus avant le chiffrement n’y toucherait pas`,
            { cite: [25] },
            '.',
          ],
        },
      ],
    },
    {
      id: 'etat-des-textes',
      heading: 'Où en sont les textes au 11 novembre 2026',
      blocks: [
        { kind: 'h3', text: 'Le régime provisoire, en vigueur' },
        {
          kind: 'p',
          text: [
            'Le règlement (UE) 2026/1881, publié le 28 juillet 2026 et en vigueur depuis le 31 juillet, est une dérogation temporaire à la directive 2002/58/CE, applicable jusqu’au 3 avril 2028',
            { cite: [2, 3] },
            `. Il permet aux messageries, sans les y obliger, de rechercher du matériel pédocriminel, connu ou non, et des sollicitations d’enfants, sous conditions. Il exclut l’audio et les communications chiffrées de bout en bout (article 1er, paragraphes 2 et 3)`,
            { cite: [2] },
            '.',
          ],
        },
        {
          kind: 'p',
          text: [
            'C’est un acte nouveau. Il reprend pour l’essentiel le règlement (UE) 2021/1232 du 14 juillet 2021',
            { cite: [8] },
            ', expiré le 3 avril 2026 après que le Parlement a rejeté, le 26 mars, une nouvelle prolongation',
            { cite: [12, 6] },
            '. Le 9 juillet 2026, le Parlement a amendé le nouveau texte pour en exclure le chiffrement de bout en bout',
            { cite: [14] },
            `${NBSP}; le Conseil a approuvé ces amendements le 23 juillet`,
            { cite: [15, 16] },
            '. Pour le Conseil, cette exclusion ne préjuge pas du texte permanent',
            { cite: [16] },
            '.',
          ],
        },
        { kind: 'h3', text: 'Le règlement permanent, non adopté' },
        {
          kind: 'p',
          text: [
            `La proposition de 2022 n’est pas adoptée${NBSP}; au 11 novembre 2026, aucun accord politique n’est connu`,
            { cite: [4, 5] },
            `. Le Parlement a fixé son mandat de négociation le 22 novembre 2023${NBSP}: des injonctions ciblées, hors chiffrement de bout en bout`,
            { cite: [9, 4] },
            `. Le Conseil a fixé le sien le 26 novembre 2025${NBSP}: obligations de détection supprimées, détection volontaire pérennisée, aucun déchiffrement imposé`,
            { cite: [10, 11] },
            '.',
          ],
        },
        {
          kind: 'p',
          text: [
            `Dans la négociation entre les deux institutions, une clause provisoirement agréée écarte toute obligation de déchiffrer (état au 22 juin 2026)`,
            { cite: [11] },
            `. Le cinquième trilogue, le 29 juin 2026, a abouti à un accord provisoire sur presque tout, sauf la détection`,
            { cite: [13] },
            `${NBSP}; le sixième, le 29 septembre, s’est tenu sans percée sur les communications privées`,
            { cite: [17, 18] },
            `. Selon la présidence irlandaise du Conseil, les contenus chiffrés de bout en bout seraient exclus des recherches`,
            { cite: [17] },
            '.',
          ],
        },
        {
          kind: 'p',
          text: [
            `Les conseillers Justice et affaires intérieures du Conseil sont convoqués les 3 et 13 novembre 2026${NBSP}; l’issue de ces réunions n’est pas connue`,
            { cite: [19, 5] },
            '.',
          ],
        },
      ],
    },
    {
      id: 'positions',
      heading: 'Les positions',
      blocks: [
        {
          kind: 'p',
          text: [
            'Ces positions sont celles de leurs auteurs, à la date indiquée. Elles sont rapportées, pas reprises à notre compte.',
          ],
        },
        {
          kind: 'positions',
          groups: [
            {
              heading: 'Critiques du texte permanent',
              items: [
                {
                  who: 'EDPB et EDPS, autorités européennes de protection des données',
                  date: '28 juillet 2022',
                  text: [
                    'L’analyse côté client conduirait vraisemblablement à un accès massif et non ciblé aux contenus.',
                    { cite: [20] },
                  ],
                },
                {
                  who: 'Service juridique du Conseil',
                  date: '26 avril 2023',
                  text: [
                    'Les injonctions de détection en messagerie risquent sérieusement d’atteindre le contenu essentiel de droits garantis par la Charte.',
                    { cite: [21] },
                  ],
                },
                {
                  who: 'Chercheurs, lettre ouverte (807 signataires de 37 pays au 12 octobre 2025)',
                  date: '9 septembre 2025',
                  text: [
                    'La détection sur l’appareil sape les protections du chiffrement de bout en bout.',
                    { cite: [23] },
                  ],
                },
                {
                  who: 'Signal',
                  date: '3 octobre 2025',
                  text: [
                    'Signal quitterait le marché plutôt que d’intégrer un dispositif de surveillance.',
                    { cite: [24] },
                  ],
                },
              ],
            },
            {
              heading: 'Critique du régime provisoire',
              items: [
                {
                  who: 'European Digital Rights (EDRi)',
                  date: '4 août 2026',
                  text: [
                    'L’analyse de masse des communications privées est disproportionnée.',
                    { cite: [1] },
                  ],
                },
              ],
            },
            {
              heading: 'Partisans de la détection volontaire',
              items: [
                {
                  who: 'Conseil de l’Union européenne',
                  date: '23 juillet 2026',
                  text: [
                    'Cette détection est cruciale, et l’expiration du régime en avril a créé un vide juridique.',
                    { cite: [16] },
                  ],
                },
                {
                  who: 'Internet Watch Foundation (IWF)',
                  date: '2026',
                  text: [
                    'Contrôler les contenus connus avant le chiffrement ne toucherait pas au chiffrement.',
                    { cite: [25] },
                  ],
                },
                {
                  who: 'France',
                  date: '23 juillet 2026',
                  text: [
                    'Elle vote pour le régime provisoire, en exprimant une forte préoccupation sur l’exclusion des communications chiffrées, qu’elle juge très large.',
                    { cite: [15] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      id: 'incertain',
      heading: 'Ce qui reste incertain ou contesté',
      blocks: [
        {
          kind: 'list',
          items: [
            [
              `Aucune interprétation officielle ne dit si l’exclusion des communications chiffrées de bout en bout couvre aussi une analyse faite sur l’appareil, avant le chiffrement`,
              { cite: [2] },
              '.',
            ],
            [
              `Le qualificatif «${NBSP}casser le chiffrement${NBSP}», appliqué à l’analyse côté client, est contesté, notamment par l’IWF`,
              { cite: [25] },
              '.',
            ],
            [
              `La date du septième trilogue diffère selon les sources${NBSP}: décembre 2026 à titre provisoire pour le Conseil, le 8 décembre pour MLex, novembre pour le Parlement`,
              { cite: [17, 28, 29] },
              '.',
            ],
            [
              `Des réserves du service juridique du Conseil, le 10 juin 2026, et des positions prêtées aux États ce jour-là ne sont connues que par un compte rendu divulgué, publié par netzpolitik.org${NBSP}; le Conseil confirme la réunion, pas sa teneur. Elles ne sont pas vérifiées et ne sont pas reprises ici`,
              { cite: [26, 27] },
              '.',
            ],
          ],
        },
      ],
    },
  ],
  diagram: {
    title: 'Où se trouve le message en clair, et où une analyse côté client s’insérerait',
    summary: `Le message n’existe en clair que sur l’appareil d’Alice et sur celui de Bob${NBSP}; le relais ne voit que des enveloppes chiffrées et des clés publiques. Une analyse côté client se placerait sur l’appareil, avant le chiffrement ou après le déchiffrement.`,
    longDescription: `Description du schéma${NBSP}: sur l’appareil d’Alice, le message passe de la saisie au texte en clair, puis au chiffrement. Une analyse côté client s’insérerait ici, entre le texte en clair et le chiffrement. Le relais ne reçoit que des enveloppes chiffrées et des clés publiques${NBSP}: aucun texte en clair, aucune clé privée. Sur l’appareil de Bob, le message est déchiffré, redevient du texte en clair et s’affiche dans le fil${NBSP}; une analyse pourrait aussi s’insérer là, après le déchiffrement.`,
    alice: { title: 'Appareil d’Alice', subtitle: 'navigateur, onglet' },
    bob: { title: 'Appareil de Bob', subtitle: 'navigateur, onglet' },
    relay: {
      title: 'Relais',
      subtitle: 'ne voit que ceci',
      envelopes: ['enveloppes', 'chiffrées'],
      keys: ['clés publiques'],
      nothing: ['aucun texte en clair', 'aucune clé privée'],
    },
    typing: 'Saisie au clavier',
    display: 'Affiché dans le fil',
    plaintext: 'Texte en clair',
    encryption: ['Chiffrement', 'une clé par message'],
    decryption: ['Déchiffrement', 'clé recalculée, puis effacée'],
    scanBefore: ['Analyse côté client', 'ici, avant le chiffrement'],
    scanAfter: ['ou ici, après', 'le déchiffrement'],
    legend: {
      device: `Sur l’appareil${NBSP}: texte en clair et clés secrètes`,
      relay: `Sur le serveur${NBSP}: clés publiques et chiffré`,
      scan: 'Où une analyse côté client devrait lire',
    },
  },
  sources: {
    heading: 'Sources',
    intro:
      'Numérotées comme dans la fiche de faits du projet. Toutes ont été consultées le 11 novembre 2026.',
    kinds: { primary: 'source primaire', advocacy: 'plaidoyer', secondary: 'source secondaire' },
    undated: (consulted) => `non datée, consultée le ${consulted}`,
    callLabel: (number) => `source ${number}`,
    opensNewTab: '(s’ouvre dans un nouvel onglet)',
  },
  back: 'Retour à la démo',
  tryDemo: 'Essayer la démo',
};
