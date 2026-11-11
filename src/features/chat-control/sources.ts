/**
 * The sources of the Chat Control page, as `docs/chat-control-faits.md`
 * lists them (checked on 2026-11-11), with the same numbers.
 *
 * Exposes `SOURCES`, the `SourceNumber` union, `FACTS_CHECKED_ON` and the
 * `Source` and `SourceLanguage` types. Titles stay in their original
 * wording, with their language, so the page marks every title written in
 * another language than its own; the publisher is given in each language.
 * Data only: nothing here is fetched.
 */

/** Day the facts and sources were checked, ISO 8601. */
export const FACTS_CHECKED_ON = '2026-11-11';

/** How the sheet classifies a source. */
export type SourceKind = 'primary' | 'advocacy' | 'secondary';

/** Language a title is written in, as a BCP 47 primary tag. */
export type SourceLanguage = 'fr' | 'en' | 'de';

/** One source. */
export interface Source {
  /** Who published it, in each language. */
  readonly publisher: { readonly fr: string; readonly en: string };
  /** Title, in its original wording. */
  readonly title: string;
  /** Language of the title (of its body, when it opens with a `titleLead`). */
  readonly titleLanguage: SourceLanguage;
  /**
   * Opening words of the title written in another language than its body
   * ("Note de la présidence" before an English title); `title` starts with
   * `text`.
   */
  readonly titleLead?: { readonly text: string; readonly language: SourceLanguage };
  /** Publication date, ISO 8601; `null` when the page is not dated (consulted on `FACTS_CHECKED_ON`). */
  readonly date: string | null;
  /** Address. */
  readonly url: string;
  /** Primary, advocacy or secondary source. */
  readonly kind: SourceKind;
}

/** The 29 sources of the sheet, by number. */
export const SOURCES = {
  1: {
    publisher: { fr: 'European Digital Rights (EDRi)', en: 'European Digital Rights (EDRi)' },
    title:
      "The 'Chat Control 1.0' saga: Big Tech can scan our private messages again – but Parliament sent a strong signal against mass surveillance",
    titleLanguage: 'en',
    date: '2026-08-04',
    url: 'https://edri.org/our-work/the-chat-control-1-0-saga-big-tech-can-scan-our-private-messages-again-but-parliament-sent-a-strong-signal-against-mass-surveillance/',
    kind: 'advocacy',
  },
  2: {
    publisher: {
      fr: 'EUR-Lex, Journal officiel de l’Union européenne',
      en: 'EUR-Lex, Official Journal of the European Union',
    },
    title:
      'Règlement (UE) 2026/1881 du Parlement européen et du Conseil du 24 juillet 2026 relatif à une dérogation temporaire à certaines dispositions de la directive 2002/58/CE',
    titleLanguage: 'fr',
    date: '2026-07-28',
    url: 'https://eur-lex.europa.eu/legal-content/FR/TXT/HTML/?uri=OJ:L_202601881',
    kind: 'primary',
  },
  3: {
    publisher: { fr: 'EUR-Lex', en: 'EUR-Lex' },
    title: "Fiche du document 32026R1881 (informations sur l'acte)",
    titleLanguage: 'fr',
    date: null,
    url: 'https://eur-lex.europa.eu/legal-content/EN/ALL/?uri=CELEX:32026R1881',
    kind: 'primary',
  },
  4: {
    publisher: {
      fr: 'Parlement européen, Observatoire législatif',
      en: 'European Parliament, Legislative Observatory',
    },
    title: 'Procedure file 2022/0155(COD)',
    titleLanguage: 'en',
    date: null,
    url: 'https://oeil.europarl.europa.eu/oeil/en/procedure-file?reference=2022/0155(COD)',
    kind: 'primary',
  },
  5: {
    publisher: { fr: 'Conseil de l’Union européenne', en: 'Council of the European Union' },
    title: 'CM 4906/26 – Notice of meeting, JHA Counsellors (CSA Regulation), 13 November 2026',
    titleLanguage: 'en',
    date: '2026-11-09',
    url: 'https://data.consilium.europa.eu/doc/document/CM-4906-2026-INIT/en/pdf',
    kind: 'primary',
  },
  6: {
    publisher: {
      fr: 'Conseil de l’Union européenne, Journal officiel série C',
      en: 'Council of the European Union, Official Journal C series',
    },
    title:
      "Statement of the Council's reasons: Position (EU) No 9/2026 of the Council at first reading (C/2026/3747)",
    titleLanguage: 'en',
    date: '2026-07-15',
    url: 'https://eur-lex.europa.eu/eli/C/2026/3747/oj/eng/pdf',
    kind: 'primary',
  },
  7: {
    publisher: { fr: 'Commission européenne (EUR-Lex)', en: 'European Commission (EUR-Lex)' },
    title:
      'Proposal for a Regulation of the European Parliament and of the Council laying down rules to prevent and combat child sexual abuse, COM(2022) 209 final',
    titleLanguage: 'en',
    date: '2022-05-11',
    url: 'https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:52022PC0209',
    kind: 'primary',
  },
  8: {
    publisher: {
      fr: 'EUR-Lex, Journal officiel de l’Union européenne',
      en: 'EUR-Lex, Official Journal of the European Union',
    },
    title:
      'Règlement (UE) 2021/1232 du Parlement européen et du Conseil du 14 juillet 2021 (JO L 274 du 30.7.2021, p. 41)',
    titleLanguage: 'fr',
    date: '2021-07-30',
    url: 'https://eur-lex.europa.eu/legal-content/FR/TXT/HTML/?uri=CELEX:32021R1232',
    kind: 'primary',
  },
  9: {
    publisher: {
      fr: 'Parlement européen (communiqué de presse)',
      en: 'European Parliament (press release)',
    },
    title: 'Child sexual abuse online: effective measures, no mass surveillance',
    titleLanguage: 'en',
    date: '2023-11-14',
    url: 'https://www.europarl.europa.eu/news/en/press-room/20231110IPR10118/child-sexual-abuse-online-effective-measures-no-mass-surveillance',
    kind: 'primary',
  },
  10: {
    publisher: {
      fr: 'Conseil de l’Union européenne (registre public)',
      en: 'Council of the European Union (public register)',
    },
    title:
      'Note 15318/25 : Proposal for a Regulation laying down rules to prevent and combat child sexual abuse - Partial mandate for negotiations with the European Parliament',
    titleLanguage: 'en',
    date: '2025-11-13',
    url: 'https://data.consilium.europa.eu/doc/document/ST-15318-2025-INIT/en/pdf',
    kind: 'primary',
  },
  11: {
    publisher: {
      fr: 'Conseil de l’Union européenne (registre public)',
      en: 'Council of the European Union (public register)',
    },
    title:
      'Note de la présidence 10499/26 : CSA Regulation - Preparation for the trilogue ; CSA Interim Regulation - State of play',
    titleLanguage: 'en',
    titleLead: { text: 'Note de la présidence', language: 'fr' },
    date: '2026-06-22',
    url: 'https://data.consilium.europa.eu/doc/document/ST-10499-2026-INIT/en/pdf',
    kind: 'primary',
  },
  12: {
    publisher: {
      fr: 'Parlement européen (communiqué de presse)',
      en: 'European Parliament (press release)',
    },
    title: 'Child sexual abuse online: voluntary detection measures will not be extended',
    titleLanguage: 'en',
    date: '2026-03-26',
    url: 'https://www.europarl.europa.eu/news/en/press-room/20260325IPR39207/child-sexual-abuse-online-voluntary-detection-measures-will-not-be-extended',
    kind: 'primary',
  },
  13: {
    publisher: {
      fr: 'Conseil de l’Union européenne (registre public)',
      en: 'Council of the European Union (public register)',
    },
    title:
      'Note de la présidence 11501/26 : Outcome of the trilogue on 29 June 2026 and next steps',
    titleLanguage: 'en',
    titleLead: { text: 'Note de la présidence', language: 'fr' },
    date: '2026-07-07',
    url: 'https://data.consilium.europa.eu/doc/document/ST-11501-2026-INIT/en/pdf',
    kind: 'primary',
  },
  14: {
    publisher: {
      fr: 'Parlement européen (service de presse)',
      en: 'European Parliament (press service)',
    },
    title: 'Combating child sexual abuse online: support for more limited ePrivacy derogation',
    titleLanguage: 'en',
    date: '2026-07-09',
    url: 'https://www.europarl.europa.eu/news/en/press-room/20260706IPR46318/combating-child-sexual-abuse-support-for-a-more-limited-eprivacy-derogation',
    kind: 'primary',
  },
  15: {
    publisher: { fr: 'Conseil de l’Union européenne', en: 'Council of the European Union' },
    title:
      'Résultat du vote – Règlement relatif à une dérogation temporaire à certaines dispositions de la directive 2002/58/CE (document 12382/26), annexe 2 : déclaration de la France',
    titleLanguage: 'fr',
    date: '2026-08-10',
    url: 'https://data.consilium.europa.eu/doc/document/ST-12382-2026-INIT/fr/pdf',
    kind: 'primary',
  },
  16: {
    publisher: {
      fr: 'Conseil de l’Union européenne (communiqué de presse)',
      en: 'Council of the European Union (press release)',
    },
    title: 'Fighting child sexual abuse online: interim measure protecting children now reinstated',
    titleLanguage: 'en',
    date: '2026-07-23',
    url: 'https://www.consilium.europa.eu/en/press/press-releases/2026/07/23/fighting-child-sexual-abuse-online-interim-measure-protecting-children-now-reinstated/',
    kind: 'primary',
  },
  17: {
    publisher: {
      fr: 'Conseil de l’Union européenne (registre public)',
      en: 'Council of the European Union (public register)',
    },
    title:
      'Document de travail WK 15082/2026 : Outcome of the 6th trilogue on 29 September 2026 and way forward',
    titleLanguage: 'en',
    titleLead: { text: 'Document de travail', language: 'fr' },
    date: '2026-09-30',
    url: 'https://data.consilium.europa.eu/doc/document/WK-15082-2026-INIT/en/pdf',
    kind: 'primary',
  },
  18: {
    publisher: {
      fr: 'Parlement européen (commission LIBE)',
      en: 'European Parliament (LIBE committee)',
    },
    title: "Combating child sexual abuse: rapporteur hails deal on new EU agency's tasks",
    titleLanguage: 'en',
    date: '2026-09-30',
    url: 'https://www.europarl.europa.eu/news/en/press-room/20260930IPR47837/combating-child-sexual-abuse-rapporteur-hails-deal-on-new-eu-agency-s-tasks',
    kind: 'primary',
  },
  19: {
    publisher: { fr: 'Conseil de l’Union européenne', en: 'Council of the European Union' },
    title: 'CM 4745/26 – Notice of meeting, JHA Counsellors (CSA Regulation), 3 November 2026',
    titleLanguage: 'en',
    date: '2026-10-28',
    url: 'https://data.consilium.europa.eu/doc/document/CM-4745-2026-INIT/en/pdf',
    kind: 'primary',
  },
  20: {
    publisher: {
      fr: 'Comité européen de la protection des données (EDPB) et Contrôleur européen de la protection des données (EDPS)',
      en: 'European Data Protection Board (EDPB) and European Data Protection Supervisor (EDPS)',
    },
    title:
      'EDPB-EDPS Joint Opinion 04/2022 on the Proposal for a Regulation laying down rules to prevent and combat child sexual abuse',
    titleLanguage: 'en',
    date: '2022-07-28',
    url: 'https://www.edpb.europa.eu/system/files/2022-07/edpb_edps_jointopinion_202204_csam_en_0.pdf',
    kind: 'primary',
  },
  21: {
    publisher: {
      fr: 'Conseil de l’Union européenne, service juridique (registre public)',
      en: 'Council of the European Union, Legal Service (public register)',
    },
    title:
      'Opinion of the Legal Service 8787/23 : Proposal for a Regulation laying down rules to prevent and combat child sexual abuse, detection orders in interpersonal communications, Articles 7 and 8 of the Charter, proportionality',
    titleLanguage: 'en',
    date: '2023-04-26',
    url: 'https://data.consilium.europa.eu/doc/document/ST-8787-2023-INIT/en/pdf',
    kind: 'primary',
  },
  22: {
    publisher: {
      fr: 'arXiv (Abelson, Anderson et douze coauteurs ; publié dans le Journal of Cybersecurity, 10(1), 2024)',
      en: 'arXiv (Abelson, Anderson and twelve co-authors; published in the Journal of Cybersecurity, 10(1), 2024)',
    },
    title: 'Bugs in our Pockets: The Risks of Client-Side Scanning',
    titleLanguage: 'en',
    date: '2021-10-14',
    url: 'https://arxiv.org/pdf/2110.07450',
    kind: 'primary',
  },
  23: {
    publisher: {
      fr: 'Collectif de chercheurs (csa-scientist-open-letter.org), 807 signataires de 37 pays au 12 octobre 2025',
      en: 'Group of researchers (csa-scientist-open-letter.org), 807 signatories from 37 countries as of 12 October 2025',
    },
    title:
      "Joint statement of scientists and researchers on the EU Presidency's new proposal for the Child Sexual Abuse Regulation (9th September 2025)",
    titleLanguage: 'en',
    date: '2025-09-09',
    url: 'https://csa-scientist-open-letter.org/Sep2025',
    kind: 'advocacy',
  },
  24: {
    publisher: {
      fr: 'Signal (déclaration de sa présidente)',
      en: 'Signal (statement by its president)',
    },
    title:
      'For a future with privacy, not mass surveillance, Germany must stand firmly against client-side scanning in the Chat Control proposal',
    titleLanguage: 'en',
    date: '2025-10-03',
    url: 'https://signal.org/blog/pdfs/germany-chat-control.pdf',
    kind: 'primary',
  },
  25: {
    publisher: { fr: 'Internet Watch Foundation (IWF)', en: 'Internet Watch Foundation (IWF)' },
    title: 'EU Failure on Child Safety: Why a Permanent CSAM Detection Law Is Urgently Needed',
    titleLanguage: 'en',
    date: null,
    url: 'https://www.iwf.org.uk/policy-work/eu/eu-failure-on-child-safety-why-csam-detection-laws-must-be-restored',
    kind: 'advocacy',
  },
  26: {
    publisher: { fr: 'netzpolitik.org', en: 'netzpolitik.org' },
    title: 'Interne Dokumente: Trilog zur Chatkontrolle geht in entscheidende Phase',
    titleLanguage: 'de',
    date: '2026-06-12',
    url: 'https://netzpolitik.org/2026/interne-dokumente-trilog-zur-chatkontrolle-geht-in-entscheidende-phase/',
    kind: 'secondary',
  },
  27: {
    publisher: {
      fr: 'Conseil de l’Union européenne (Secrétariat général)',
      en: 'Council of the European Union (General Secretariat)',
    },
    title:
      'WK 8875/2026 – Comments from delegations (following the JHA Counsellors meeting on 10 June 2026)',
    titleLanguage: 'en',
    date: '2026-06-17',
    url: 'https://data.consilium.europa.eu/doc/document/WK-8875-2026-INIT/en/pdf',
    kind: 'primary',
  },
  28: {
    publisher: { fr: 'MLex', en: 'MLex' },
    title: 'Online providers may see EU lawmakers soften demands for private CSAM searches',
    titleLanguage: 'en',
    date: '2026-10-22',
    url: 'https://www.mlex.com/mlex/articles/2541308',
    kind: 'secondary',
  },
  29: {
    publisher: { fr: 'Parlement européen', en: 'European Parliament' },
    title: 'Legislative Train Schedule - New legislation to fight child sexual abuse online',
    titleLanguage: 'en',
    date: '2026-10-25',
    url: 'https://www.europarl.europa.eu/legislative-train/theme-promoting-our-european-way-of-life/file-combating-child-sexual-abuse-online',
    kind: 'primary',
  },
} as const satisfies Record<number, Source>;

/** Number of a source in the sheet and on the page. */
export type SourceNumber = keyof typeof SOURCES;
