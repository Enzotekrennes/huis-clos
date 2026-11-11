/**
 * English text of the Chat Control page: the same facts, sources and order
 * as the French text (`content.fr.ts`), which is the reference.
 *
 * Exposes `CONTENT_EN`. Every fact comes from `docs/chat-control-faits.md`
 * (checked on 2026-11-11); see the French module for the rules.
 */
import type { ChatControlContent } from './content.ts';

export const CONTENT_EN: ChatControlContent = {
  kicker: 'Understanding the debate',
  lede: [
    '“Chat Control” is the nickname their opponents give to two European texts on fighting child sexual abuse online',
    { cite: [1, 2, 7] },
    '. This page explains where the message exists in clear in an end-to-end encrypted messenger such as this demo, what the 2022 proposal required, why an analysis of messages would then take place on the device, and where the texts stand.',
  ],
  checked: 'Facts checked on 11 November 2026 against primary sources.',
  evolving:
    'The negotiations are moving: this page describes what was known on that date and may be out of date.',
  sections: [
    {
      id: 'clair',
      heading: 'Where the message exists in clear',
      blocks: [
        {
          kind: 'p',
          text: [
            'In an end-to-end encrypted messenger, only the sender and the recipients access the content in clear; the provider’s servers only relay encrypted data',
            { cite: [20] },
            '.',
          ],
        },
        {
          kind: 'p',
          text: [
            'This is what the demo shows: Alice and Bob read their messages in their tab, while the server view only shows public keys and encrypted envelopes, noise to anyone without the keys.',
          ],
        },
      ],
    },
    {
      id: 'proposition-2022',
      heading: 'What the 2022 proposal required',
      blocks: [
        {
          kind: 'p',
          text: [
            'On 11 May 2022, the European Commission proposed a permanent regulation, COM(2022) 209 (procedure 2022/0155(COD))',
            { cite: [7, 4] },
            '. It provided for binding detection orders, issued by an independent judicial or administrative authority. They covered known or new child sexual abuse material and the solicitation of children, without excluding end-to-end encrypted services; the choice of technologies was left to the provider',
            { cite: [7] },
            '.',
          ],
        },
        {
          kind: 'p',
          text: [
            'Its opponents nickname this permanent text “Chat Control 2.0”, and the interim regime “Chat Control 1.0”',
            { cite: [1] },
            '.',
          ],
        },
      ],
    },
    {
      id: 'appareil',
      heading: 'Why an analysis would take place on the device',
      blocks: [
        {
          kind: 'p',
          text: [
            'Since the servers only relay encrypted data, an analysis of messages can only take place on the device, short of giving up encryption or getting around it',
            { cite: [20, 21] },
            '.',
          ],
        },
        {
          kind: 'p',
          text: [
            'This is client-side scanning: a program examines the content in clear on the device, before encryption or after receipt, by comparing it with fingerprints of known content or by means of classifiers, then reports it to a third party or shows a local alert',
            { cite: [22] },
            '. The diagram locates that spot in the application of the demo.',
          ],
        },
        { kind: 'diagram' },
        { kind: 'h3', text: 'What it changes' },
        {
          kind: 'p',
          text: [
            'The encryption between the two devices is not changed: the relay still sees only noise. What changes is that a program reads the message in clear on the device, beside Alice and Bob, and can report something about it to a third party',
            { cite: [22] },
            '. In the model the demo shows, that clear text only exists for the two people talking to each other.',
          ],
        },
        {
          kind: 'p',
          text: [
            'Saying that this analysis “breaks” encryption is a characterisation, and it is disputed: researchers consider that it undermines the protections of end-to-end encryption',
            { cite: [23] },
            ', while the Internet Watch Foundation holds that checking known content before encryption would leave encryption untouched',
            { cite: [25] },
            '.',
          ],
        },
      ],
    },
    {
      id: 'etat-des-textes',
      heading: 'Where the texts stand on 11 November 2026',
      blocks: [
        { kind: 'h3', text: 'The interim regime, in force' },
        {
          kind: 'p',
          text: [
            'Regulation (EU) 2026/1881, published on 28 July 2026 and in force since 31 July, is a temporary derogation from Directive 2002/58/EC, applicable until 3 April 2028',
            { cite: [2, 3] },
            '. It allows messaging services, without obliging them, to search for child sexual abuse material, known or not, and for the solicitation of children, under conditions. It excludes audio and end-to-end encrypted communications (Article 1, paragraphs 2 and 3)',
            { cite: [2] },
            '.',
          ],
        },
        {
          kind: 'p',
          text: [
            'It is a new act. It largely takes over Regulation (EU) 2021/1232 of 14 July 2021',
            { cite: [8] },
            ', which expired on 3 April 2026 after Parliament rejected a further extension on 26 March',
            { cite: [12, 6] },
            '. On 9 July 2026, Parliament amended the new text to exclude end-to-end encryption',
            { cite: [14] },
            '; the Council approved these amendments on 23 July',
            { cite: [15, 16] },
            '. For the Council, this exclusion is without prejudice to the permanent text',
            { cite: [16] },
            '.',
          ],
        },
        { kind: 'h3', text: 'The permanent regulation, not adopted' },
        {
          kind: 'p',
          text: [
            'The 2022 proposal is not adopted; on 11 November 2026, no political agreement is known',
            { cite: [4, 5] },
            '. Parliament set its negotiating mandate on 22 November 2023: targeted orders, end-to-end encryption excluded',
            { cite: [9, 4] },
            '. The Council set its own on 26 November 2025: detection obligations removed, voluntary detection made permanent, no decryption imposed',
            { cite: [10, 11] },
            '.',
          ],
        },
        {
          kind: 'p',
          text: [
            'In the negotiation between the two institutions, a provisionally agreed clause rules out any obligation to decrypt (state as of 22 June 2026)',
            { cite: [11] },
            '. The fifth trilogue, on 29 June 2026, reached a provisional agreement on almost everything except detection',
            { cite: [13] },
            '; the sixth, on 29 September, ended without a breakthrough on private communications',
            { cite: [17, 18] },
            '. According to the Irish Presidency of the Council, end-to-end encrypted content would be excluded from searches',
            { cite: [17] },
            '.',
          ],
        },
        {
          kind: 'p',
          text: [
            'The Council’s Justice and Home Affairs Counsellors are convened on 3 and 13 November 2026; the outcome of these meetings is not known',
            { cite: [19, 5] },
            '.',
          ],
        },
      ],
    },
    {
      id: 'positions',
      heading: 'Positions',
      blocks: [
        {
          kind: 'p',
          text: [
            'These positions are their authors’, on the date given. They are reported, not endorsed.',
          ],
        },
        {
          kind: 'positions',
          groups: [
            {
              heading: 'Critics of the permanent text',
              items: [
                {
                  who: 'EDPB and EDPS, the European data protection authorities',
                  date: '28 July 2022',
                  text: [
                    'Client-side scanning would likely lead to massive and untargeted access to content.',
                    { cite: [20] },
                  ],
                },
                {
                  who: 'Legal Service of the Council',
                  date: '26 April 2023',
                  text: [
                    'Detection orders in messaging seriously risk affecting the essence of rights guaranteed by the Charter.',
                    { cite: [21] },
                  ],
                },
                {
                  who: 'Researchers, open letter (807 signatories from 37 countries as of 12 October 2025)',
                  date: '9 September 2025',
                  text: [
                    'Detection on the device undermines the protections of end-to-end encryption.',
                    { cite: [23] },
                  ],
                },
                {
                  who: 'Signal',
                  date: '3 October 2025',
                  text: [
                    'Signal would leave the market rather than build in a surveillance mechanism.',
                    { cite: [24] },
                  ],
                },
              ],
            },
            {
              heading: 'Critic of the interim regime',
              items: [
                {
                  who: 'European Digital Rights (EDRi)',
                  date: '4 August 2026',
                  text: [
                    'Mass scanning of private communications is disproportionate.',
                    { cite: [1] },
                  ],
                },
              ],
            },
            {
              heading: 'Supporters of voluntary detection',
              items: [
                {
                  who: 'Council of the European Union',
                  date: '23 July 2026',
                  text: [
                    'This detection is crucial, and the expiry of the regime in April created a legal vacuum.',
                    { cite: [16] },
                  ],
                },
                {
                  who: 'Internet Watch Foundation (IWF)',
                  date: '2026',
                  text: [
                    'Checking known content before encryption would leave encryption untouched.',
                    { cite: [25] },
                  ],
                },
                {
                  who: 'France',
                  date: '23 July 2026',
                  text: [
                    'It votes for the interim regime, expressing strong concern about the exclusion of encrypted communications, which it considers very broad.',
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
      heading: 'What remains uncertain or disputed',
      blocks: [
        {
          kind: 'list',
          items: [
            [
              'No official interpretation says whether the exclusion of end-to-end encrypted communications also covers an analysis done on the device, before encryption',
              { cite: [2] },
              '.',
            ],
            [
              'The characterisation “breaking encryption”, applied to client-side scanning, is disputed, notably by the IWF',
              { cite: [25] },
              '.',
            ],
            [
              'The date of the seventh trilogue differs between sources: December 2026 provisionally for the Council, 8 December for MLex, November for Parliament',
              { cite: [17, 28, 29] },
              '.',
            ],
            [
              'Reservations of the Council’s Legal Service on 10 June 2026, and positions attributed to the Member States that day, are only known from a leaked report published by netzpolitik.org; the Council confirms the meeting, not its content. They are not verified and are not repeated here',
              { cite: [26, 27] },
              '.',
            ],
          ],
        },
      ],
    },
  ],
  diagram: {
    title: 'Where the message exists in clear, and where client-side scanning would fit',
    summary:
      'The message only exists in clear on Alice’s device and on Bob’s; the relay only sees encrypted envelopes and public keys. Client-side scanning would sit on the device, before encryption or after decryption.',
    longDescription:
      'Description of the diagram: on Alice’s device, the message goes from typing to clear text, then to encryption. Client-side scanning would fit here, between the clear text and encryption. The relay only receives encrypted envelopes and public keys: no clear text, no private key. On Bob’s device, the message is decrypted, becomes clear text again and is shown in the thread; an analysis could also fit there, after decryption.',
    alice: { title: 'Alice’s device', subtitle: 'browser, tab' },
    bob: { title: 'Bob’s device', subtitle: 'browser, tab' },
    relay: {
      title: 'Relay',
      subtitle: 'only sees this',
      envelopes: ['encrypted', 'envelopes'],
      keys: ['public keys'],
      nothing: ['no clear text', 'no private key'],
    },
    typing: 'Typed on the keyboard',
    display: 'Shown in the thread',
    plaintext: 'Clear text',
    encryption: ['Encryption', 'one key per message'],
    decryption: ['Decryption', 'key derived, then erased'],
    scanBefore: ['Client-side scanning', 'here, before encryption'],
    scanAfter: ['or here, after', 'decryption'],
    legend: {
      device: 'On the device: clear text and secret keys',
      relay: 'On the server: public keys and ciphertext',
      scan: 'Where client-side scanning would read',
    },
  },
  sources: {
    heading: 'Sources',
    intro: 'Numbered as in the project’s fact sheet. All were consulted on 11 November 2026.',
    kinds: { primary: 'primary source', advocacy: 'advocacy', secondary: 'secondary source' },
    undated: (consulted) => `undated, consulted on ${consulted}`,
    callLabel: (number) => `source ${number}`,
    opensNewTab: '(opens in a new tab)',
  },
  back: 'Back to the demo',
  tryDemo: 'Try the demo',
};
